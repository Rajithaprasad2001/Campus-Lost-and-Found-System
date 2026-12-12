// LOCAL MANUAL TESTING ONLY. Used by docker-compose.local.yml, never by CI or production.
// Creates verified student accounts A-E so the claim workflow can be tested
// without email delivery. Refuses to run when NODE_ENV=production.
import 'dotenv/config';
import { PrismaClient, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';

if (process.env.NODE_ENV === 'production') throw new Error('seed.local.ts must not run in production');
const password = process.env.DEMO_STUDENT_PASSWORD;
if (!password || password.length < 10) throw new Error('Set DEMO_STUDENT_PASSWORD (10+ characters)');

const prisma = new PrismaClient();
async function main() {
  const passwordHash = await bcrypt.hash(password!, 12);
  for (const letter of ['a', 'b', 'c', 'd', 'e']) {
    const email = `student.${letter}@engug.ruh.ac.lk`;
    await prisma.user.upsert({
      where: { email },
      update: { passwordHash, emailVerifiedAt: new Date(), role: Role.USER },
      create: { email, fullName: `Student ${letter.toUpperCase()}`, passwordHash, role: Role.USER, emailVerifiedAt: new Date() }
    });
  }
  console.log('Local demo students ready: student.a … student.e @engug.ruh.ac.lk');
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
