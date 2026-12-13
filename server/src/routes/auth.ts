import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { prisma } from '../lib/db.js';
import { ApiError, EMAIL_DELIVERY_FAILED, EMAIL_NOT_VERIFIED } from '../lib/errors.js';
import { emailProvider, env, isUniversityEmail } from '../lib/env.js';
import { EmailDeliveryError, sendEmail } from '../services/email.js';
import { clearSession, setSession, signSession } from '../lib/auth.js';
import { requireAuth } from '../middleware/guards.js';

export const authRouter = Router();
const registerSchema = z.object({ fullName:z.string().trim().min(2).max(90), email:z.string().trim().email().max(160), password:z.string().min(10).max(100) });
const loginSchema = z.object({email:z.string().trim().email(),password:z.string().min(1)});
const emailSchema = z.object({email:z.string().trim().email()});
const userView = (u:{id:string;fullName:string;email:string;role:string}) => ({id:u.id,fullName:u.fullName,email:u.email,role:u.role});

// A new verification email is sent at most once per minute per account, which
// protects the email provider's daily quota from repeated "resend" clicks.
export const RESEND_COOLDOWN_MS = 60 * 1000;
const deliveryUnavailable = () => new ApiError(503,'Email delivery is not configured. Please contact the administrator.');
const deliveryFailed = (accountCreated: boolean) => new ApiError(502, accountCreated
  ? 'We could not send the verification email. Please try again in a few minutes.'
  : 'We could not send the verification email, so your account was not created. Please try again in a few minutes.', EMAIL_DELIVERY_FAILED);

// Without an email provider (local development only), sendVerification prints the link
// to the backend terminal instead of sending it; only then does the UI mention that.
const printsDevLink = () => emailProvider === 'none' && env.NODE_ENV !== 'production';

async function sendVerification(userId:string,email:string):Promise<void> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  // The new token replaces older ones only once its email has gone out, so a failed
  // send keeps the previous link working and doesn't start the resend cooldown.
  const created = await prisma.emailVerificationToken.create({data:{userId,tokenHash,expiresAt:new Date(Date.now()+30*60*1000)}});
  const url = `${env.CLIENT_URL}/verify?token=${token}`;
  try {
    if (emailProvider === 'none') {
      if (!printsDevLink()) throw deliveryUnavailable();
      console.log(`\n[DEV ONLY] Verification link for ${email}:\n${url}\n`);
    } else {
      await sendEmail({to:email,subject:'Verify your Campus Lost & Found email',text:`Open this link to verify your account (valid for 30 minutes):\n${url}`});
    }
  } catch (e) {
    await prisma.emailVerificationToken.delete({where:{id:created.id}});
    throw e;
  }
  await prisma.emailVerificationToken.deleteMany({where:{userId,id:{not:created.id}}});
}

authRouter.post('/register',async(req,res,next)=>{
  try {
    if (env.NODE_ENV === 'production' && emailProvider === 'none') throw new ApiError(503,'Registration is unavailable until email delivery is configured.');
    const data = registerSchema.parse(req.body);
    const email = data.email.toLowerCase();
    if (!isUniversityEmail(email)) throw new ApiError(400,'Use an approved University of Ruhuna email address.');
    const existing = await prisma.user.findUnique({where:{email},select:{emailVerifiedAt:true}});
    if (existing && !existing.emailVerifiedAt) throw new ApiError(409,'This email address is already registered but not verified yet. Use "Resend verification email" on the login page.',EMAIL_NOT_VERIFIED);
    if (existing) throw new ApiError(409,'This email address is already registered.');
    const passwordHash = await bcrypt.hash(data.password,12);
    const user = await prisma.user.create({data:{fullName:data.fullName,email,passwordHash}});
    // No email, no account: an account whose verification email never left could
    // never be verified, so it is deleted (its token cascades) and the user retries.
    try { await sendVerification(user.id,email); } catch(e) {
      await prisma.user.delete({where:{id:user.id}});
      throw e instanceof EmailDeliveryError ? deliveryFailed(false) : e;
    }
    res.status(201).json({success:true,message:`Account created. Check your university email for verification.${printsDevLink() ? ' In local development, the verification link is printed in the backend terminal.' : ''}`});
  } catch(e) {next(e);}
});

authRouter.post('/resend-verification',async(req,res,next)=>{
  try {
    const {email} = emailSchema.parse(req.body);
    const user = await prisma.user.findUnique({where:{email:email.toLowerCase()}});
    if (user && !user.emailVerifiedAt) {
      const latest = await prisma.emailVerificationToken.findFirst({where:{userId:user.id},orderBy:{createdAt:'desc'},select:{createdAt:true}});
      const coolingDown = latest && Date.now() - latest.createdAt.getTime() < RESEND_COOLDOWN_MS;
      if (!coolingDown) {
        try { await sendVerification(user.id,user.email); } catch(e) {
          throw e instanceof EmailDeliveryError ? deliveryFailed(true) : e;
        }
      }
    }
    res.json({success:true,message:'If the account needs verification, a new link has been sent. You can request another one after a minute.'});
  } catch(e) {next(e);}
});

authRouter.post('/verify',async(req,res,next)=>{
  try {
    const {token} = z.object({token:z.string().regex(/^[0-9a-f]{64}$/)}).parse(req.body);
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const record = await prisma.emailVerificationToken.findUnique({where:{tokenHash}});
    if (!record || record.expiresAt < new Date()) throw new ApiError(400,'Verification link is invalid or expired.');
    await prisma.$transaction(async(tx)=>{
      await tx.user.update({where:{id:record.userId},data:{emailVerifiedAt:new Date()}});
      await tx.emailVerificationToken.deleteMany({where:{userId:record.userId}});
    });
    res.json({success:true,message:'Email verified. You can now log in.'});
  }catch(e){next(e);}
});

authRouter.post('/login',async(req,res,next)=>{
  try {
    const {email,password} = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({where:{email:email.toLowerCase()}});
    if (!user || !(await bcrypt.compare(password,user.passwordHash))) throw new ApiError(401,'Incorrect email or password.');
    if (!user.emailVerifiedAt) throw new ApiError(403,'Verify your university email before logging in.',EMAIL_NOT_VERIFIED);
    setSession(res,signSession(user.id,user.sessionVersion));
    res.json({success:true,data:{user:userView(user)},message:'Logged in successfully.'});
  }catch(e){next(e);}
});

authRouter.get('/me',requireAuth,(req,res)=>res.json({success:true,data:{user:req.user}}));
authRouter.post('/logout',requireAuth,async(req,res,next)=>{
  try {
    await prisma.user.update({where:{id:req.user!.id},data:{sessionVersion:{increment:1}}});
    clearSession(res);
    res.json({success:true,message:'Logged out.'});
  }catch(e){next(e);}
});
