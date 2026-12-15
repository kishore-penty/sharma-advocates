import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const required = ['RESEND_API_KEY','EMAIL_FROM','WA_TOKEN','WA_PHONE_ID','WA_VERSION'];

export function website(env = process.env, send = fetch) {
  const live = required.every(key => env[key]?.trim());
  const page = live ? html.replace('data-mode="preview"', 'data-mode="live"') : html;
  const limits = new Map();

  async function notify(channel, url, token, body) {
    try {
      const result = await send(url, {
        method:'POST', signal:AbortSignal.timeout(12000),
        headers:{Authorization:`Bearer ${token}`, 'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
      const payload = await result.json();
      const id = channel === 'email' ? payload?.id : payload?.messages?.[0]?.id;
      if(result.ok && id) return true;
      console.error(channel, 'not accepted', result.status);
    } catch(error) {
      console.error(channel, 'request failed', error.name);
    }
    return false;
  }

  return createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    const reply = (status, data) => res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    const path = req.url.split('?')[0];
    if(req.method === 'GET' && ['/', '/index.html'].includes(path)){
      return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);
    }
    if(path !== '/api/enquiry' || req.method !== 'POST') return reply(404,{error:'Not found'});
    if(!live) return reply(503,{error:'Delivery not configured'});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reply(415,{error:'JSON required'});
    let input;
    try {
      const chunks = [];
      let size = 0;
      for await(const chunk of req){
        size += chunk.length;
        if(size > 8192) return reply(413,{error:'Request too large'});
        chunks.push(chunk);
      }
      input = JSON.parse(Buffer.concat(chunks).toString());
    } catch(error) {
      return reply(400,{error:'Invalid request'});
    }
    const {name, phone, message, consent} = input ?? {};
    const text = (v,max) => typeof v === 'string' && v.trim() && v.length <= max;
    if(consent !== true || !text(name,70) || !text(message,400) ||
       typeof phone !== 'string' || !/^\+?\d{7,15}$/.test(phone)){
      return reply(400,{error:'Invalid enquiry'});
    }
    const now = Date.now();
    for(const [key,value] of limits) if(value.until <= now) limits.delete(key);
    const ip = req.socket.remoteAddress;
    const limit = limits.get(ip) ?? {count:0,until:now+600000};
    if(++limit.count > 5) return reply(429,{error:'Please try later'});
    limits.set(ip,limit);

    const parameters = [name,phone,message].map(value => ({
      type:'text', text:value.trim().replace(/\s+/g,' ')
    }));
    const [email,whatsapp] = await Promise.all([
      notify('email','https://api.resend.com/emails',env.RESEND_API_KEY,{
        from:env.EMAIL_FROM, to:['advocate4society@gmail.com'],
        subject:'Website callback request',
        text:`Name: ${parameters[0].text}\nMobile: ${phone}\nMessage: ${message.trim()}`
      }),
      notify('whatsapp',`https://graph.facebook.com/${env.WA_VERSION}/${env.WA_PHONE_ID}/messages`,env.WA_TOKEN,{
        messaging_product:'whatsapp',to:'919989735926',type:'template',
        template:{name:'website_callback',language:{code:'en_US'},components:[{type:'body',parameters}]}
      })
    ]);
    reply(email || whatsapp ? 202 : 502,{email,whatsapp});
  });
}

if(import.meta.main){
  const missing = required.filter(key => !process.env[key]?.trim());
  if(missing.length) console.warn('Manual drafts only. Missing settings:',missing.join(', '));
  const port = Number(process.env.PORT || 3000);
  website().listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Website listening on port ${port}`));
}
