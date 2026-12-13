// Vercel Function entry: every /api/* request is rewritten here (see vercel.json)
// and handled by the compiled Express app. The app never calls listen() here;
// server/src/index.ts (listen + shutdown) is only used by Docker and local runs.
export { default } from '../server/dist/app.js';
