import { APP_VERSION, APP_UPDATED_AT } from '../src/version.js';
// Keep both public utility endpoints in one Vercel function so the project
// stays within the Hobby plan limit (12 Serverless Functions).
// /api/version is rewritten here with ?route=version in vercel.json.
export default async function handler(req, res) {
  const route = Array.isArray(req.query?.route)
    ? req.query.route[0]
    : req.query?.route;

  if (route === 'library-content' || route === 'rules-pdf') {
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='GET')return res.status(405).json({ok:false});
    try {
      const {libraryContent,readRulesPdf}=await import('../server/library-content.js');
      if(route==='library-content')return res.status(200).json(await libraryContent());
      const pdf=await readRulesPdf();
      res.setHeader('Content-Type','application/pdf');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");
      res.setHeader('Content-Disposition',`${req.query?.download==='1'?'attachment':'inline'}; filename="kutuphane-kurallari.pdf"`);
      return res.status(200).send(pdf);
    }catch(e){return res.status(e.status||503).json({ok:false,message:e.status?e.message:'İçerik şu anda yüklenemiyor.'});}
  }

  if (route === 'version') {
    // Maintain the existing /api/version response and cache semantics.
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      version: APP_VERSION,
      updatedAt: APP_UPDATED_AT,
      commit: process.env.VERCEL_GIT_COMMIT_SHA || 'manual-upload'
    });
  }

  // Preserve the existing /api/server-time contract for break timers.
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (req.method !== 'GET') return res.status(405).json({ ok: false });
  return res.status(200).json({ ok: true, at: Date.now() });
}
