import express from 'express';
import helmet from 'helmet';
import type { RequestHandler } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { allowedOrigins, env } from './lib/env.js';
import { prisma } from './lib/db.js';
import { authRouter } from './routes/auth.js';
import { reportsRouter } from './routes/reports.js';
import { adminRouter } from './routes/admin.js';
import { publicReportsRouter } from './routes/publicReports.js';
import { claimsRouter } from './routes/claims.js';
import { checkOrigin,errorHandler } from './middleware/guards.js';

export const app = express();
app.disable('x-powered-by');
// Behind Vercel (rewrite) -> Render (load balancer) set TRUST_PROXY=2 so req.ip is
// the real client IP (rate limiting) and req.secure reflects the original HTTPS.
if (env.TRUST_PROXY > 0) app.set('trust proxy', env.TRUST_PROXY);
const helmetFactory = helmet as unknown as () => RequestHandler;
app.use(helmetFactory());
app.use(cors({origin:(origin,callback)=>callback(null,!origin||allowedOrigins.includes(origin)),credentials:true}));
app.use(express.json({limit:'1mb'}));
app.use(cookieParser());
app.use(checkOrigin);
// Liveness: no database access, so platform health checks don't keep the
// scale-to-zero database awake. /api/health is an alias.
const liveness: RequestHandler = (_req,res)=>res.json({success:true,data:{service:'clfr-sprint1',status:'ok',version:env.APP_VERSION}});
app.get('/api/v1/health',liveness);
app.get('/api/health',liveness);
// Readiness: confirms the database connection (used after deployments).
app.get('/api/v1/health/db',async(_req,res)=>{
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({success:true,data:{status:'ok',database:'connected',version:env.APP_VERSION}});
  } catch {
    res.status(503).json({success:false,message:'Database unavailable.',data:{status:'degraded',database:'unreachable',version:env.APP_VERSION}});
  }
});
app.use('/api/v1/public', publicReportsRouter);
app.use('/api/v1/auth',rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:'draft-7',legacyHeaders:false}),authRouter);
app.use('/api/v1/reports',reportsRouter);
app.use('/api/v1/claims',claimsRouter);
app.use('/api/v1/admin',adminRouter);
app.use((_req,res)=>res.status(404).json({success:false,message:'Route not found.'}));
app.use(errorHandler);

export default app;