import { readFileSync } from 'node:fs';

const logo = readFileSync(new URL('./siteintel-email.png', import.meta.url));
const logoId = 'wordmark@siteintel';
const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);
const font = 'Arial,Helvetica,sans-serif';

function billingLink() {
  for (const origin of (process.env.FRONTEND_ORIGINS || '').split(',')) {
    try {
      const url = new URL(origin.trim());
      if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' &&
          !url.search && !url.hash) return url.origin + '/billing';
    } catch { /* Skip invalid or empty entries. */ }
  }
}

function template({subject,preview,category,title,body,label,value,note,footer,url,code=false}) {
  const text = [title,body,label+' '+value,note,url && 'Open Billing & Usage: '+url,footer]
    .filter(Boolean).join('\n\n');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escape(subject)}</title>
<style>@media only screen and (max-width:480px){.pad{padding-left:20px!important;padding-right:20px!important}.outer{padding:16px 8px!important}h1{font-size:23px!important;line-height:29px!important}}</style>
</head><body style="margin:0;padding:0;background:#f1f5fb;font-family:${font}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escape(preview)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f1f5fb"><tr>
<td class="outer" align="center" style="padding:36px 12px">
<!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:560px;border:1px solid #dce4f0;border-top:4px solid #2d55c4;border-radius:5px;table-layout:fixed">
<tr><td class="pad" style="padding:24px 36px;border-bottom:1px solid #e3eaf5">
<img src="cid:${logoId}" alt="SiteIntel" width="145" height="32" style="display:block;border:0;color:#0b1b3a;font:700 22px ${font}"></td></tr>
<tr><td class="pad" style="padding:32px 36px;color:#405370;font:16px/25px ${font};overflow-wrap:anywhere;word-break:break-word">
<p style="margin:0 0 10px;color:#2d55c4;font:bold 11px/16px ${font};letter-spacing:1.6px">${escape(category)}</p>
<h1 style="margin:0 0 14px;color:#0b1b3a;font:bold 26px/33px ${font}">${escape(title)}</h1>
<p style="margin:0 0 24px">${escape(body)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td bgcolor="#eef3ff" align="center" style="padding:18px 8px;border:1px solid #d6e1ff;border-radius:5px;font:14px/20px ${font};color:#405370">
${escape(label)}<div style="padding-top:6px;color:#163b9f;font:${code?'bold 32px/40px Courier New,monospace;letter-spacing:5px':'bold 19px/26px '+font}">${escape(value)}</div>
</td></tr></table>
<p style="margin:20px 0 0;font:15px/23px ${font}">${escape(note)}</p>
${url ? `<table role="presentation" cellspacing="0" cellpadding="0"><tr><td height="24"></td></tr>
<tr><td bgcolor="#2d55c4" style="border-radius:4px;mso-padding-alt:14px 20px">
<a href="${escape(url)}" style="display:inline-block;padding:14px 20px;color:#ffffff;text-decoration:none;font:bold 15px/20px ${font}">Open Billing &amp; Usage</a>
</td></tr></table>` : ''}
</td></tr>
<tr><td class="pad" bgcolor="#f9fbff" style="padding:20px 36px;border-top:1px solid #e3eaf5;color:#536683;font:13px/20px ${font}">${escape(footer)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return {subject,text,html,attachments:[{filename:'SiteIntel.png',content:logo,
    contentType:'image/png',contentDisposition:'inline',cid:logoId}]};
}

export function verificationEmail(code) {
  return template({
    subject:'Verify your SiteIntel email', category:'ACCOUNT SECURITY', title:'Verify your email',
    preview:'Your SiteIntel verification code expires in 10 minutes.',
    body:'Enter this code in SiteIntel to confirm your email address.',
    label:'Verification code',value:code,code:true,
    note:'This code expires in 10 minutes. Never share it with anyone.',
    footer:'If you didn’t request this code, you can safely ignore this email.'
  });
}

export function resetCodeEmail(code) {
  return template({
    subject:'Reset your SiteIntel password',category:'ACCOUNT SECURITY',title:'Reset your password',
    preview:'Your password reset code expires in 10 minutes.',
    body:'Enter this code on the SiteIntel password reset screen to choose a new password.',
    label:'Password reset code',value:code,code:true,
    note:'This code expires in 10 minutes. Never share it with anyone.',
    footer:'If you didn’t request a reset, ignore this email. Your password has not changed.'
  });
}

export function passwordChangedEmail() {
  return template({
    subject:'Your SiteIntel password was changed',category:'ACCOUNT SECURITY',title:'Password updated',
    preview:'Your SiteIntel password was changed and previous sessions were signed out.',
    body:'You can now sign in with your new password.',
    label:'Account security',value:'Previous sessions signed out',
    note:'If you didn’t make this change, secure your email account and use Forgot password on SiteIntel immediately.',
    footer:'SiteIntel will never ask you to share your password or verification codes.'
  });
}

export function analyticsEmail(kind,host,grant,deletion) {
  const expired = kind === 'expiry';
  const full = kind === 'full';
  const title = expired ? 'Your Analytics access has expired' :
    full ? 'You’ve used all your Analytics allowance' : 'You’ve used at least 80% of your Analytics allowance';
  const format = n => n.toLocaleString('en-IN');
  const value = expired ? new Intl.DateTimeFormat('en-IN',{
    timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'medium'
  }).format(deletion)+' IST' :
    format(grant.used.analyticsPageviews ?? grant.used.analyticsEvents ?? 0)+' of '+format(grant.limits.analyticsPageviews ?? grant.limits.analyticsEvents);
  return template({
    subject:'SiteIntel Analytics: '+title+' · '+host,category:'WEBSITE ANALYTICS',title,
    preview:expired?'Renew to keep your analytics data.':'Check your usage allowance for '+host+'.',
    body:expired ? 'Renew Analytics for '+host+' to keep your existing data.' :
      'Here’s the usage for your current plan on '+host+'.',
    label:expired?'Earliest scheduled deletion':grant.limits.analyticsPageviews ? 'Pageviews used' : 'Events used',value,
    note:expired?'Without renewal, your analytics data may be deleted on or after this date.':
      full?'Review your plans in Billing & Usage to resume tracking.':
      'Tracking pauses when your allowance runs out. Check your remaining allowance in Billing & Usage.',
    footer:'You’re receiving this notice because you manage '+host+' in SiteIntel.',
    url:billingLink()
  });
}
