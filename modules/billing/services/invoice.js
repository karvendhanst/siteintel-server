import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import User from '../../../models/User.model.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { accessMode } from './paymentScope.js';

// Vector paths from frontend/src/assets/siteintel-logo.svg, bundled for standalone API deployment.
const logo = JSON.parse(readFileSync(new URL('./logo.json', import.meta.url)));
const stamp = new Intl.DateTimeFormat('en-IN', {
  timeZone:'Asia/Kolkata', day:'numeric', month:'short', year:'numeric', hour:'numeric', minute:'2-digit'
});
const date = value => stamp.format(new Date(value)) + ' IST';
const money = paise => 'INR ' + (paise / 100).toFixed(2);

export async function invoiceFor(ownerId, paymentId) {
  if (!/^pay_[a-zA-Z0-9]{1,64}$/.test(paymentId)) throw ApiError.notFound('Invoice unavailable.');
  const mode = accessMode();
  const order = await mongoose.connection.collection('billing_orders').findOne({
    ownerId, paymentId, key:new RegExp('^rzp_'+mode+'_'), paymentMode:{$in:[mode,null]},
    state:{$in:['paid','refunded']}
  });
  if (!order) throw ApiError.notFound('Invoice unavailable.');
  const [user,site,grants] = await Promise.all([
    User.findById(ownerId).select('email').lean(),
    Domain.findOne({ownerId,domainId:order.domainIds[0]}).select('host').lean(),
    mongoose.connection.collection('billing_grants').find({ownerId,purchaseId:order._id}).toArray()
  ]);
  return renderInvoice(order,{email:user?.email,host:site?.host,grant:grants.find(g=>g.features?.analytics) || grants[0],audit:grants.find(g=>g.productKey==="site_audit"),mode});
}

export function renderInvoice(order,{email,host,grant,audit,mode}) {
  const {product:p,paidAt,refundedAt,paymentId,providerId} = order;
  const refund = order.state === 'refunded' ? p.amountPaise : order.amountRefunded || 0;
  const status = order.state === 'refunded' ? 'Refunded' : order.upgradeReview ? 'Under review' :
    refund ? 'Partially refunded' : 'Paid';
  const number = 'SI-' + (providerId || paymentId).replace(/^(order|pay)_/,'');
  const doc = new PDFDocument({size:'A4',margin:0,info:{Title:'SiteIntel invoice '+number,Author:'SiteIntel'}});
  const chunks = [];
  const result = new Promise((resolve,reject)=>{
    doc.on('data',chunk=>chunks.push(chunk));
    doc.on('error',reject);
    doc.on('end',()=>resolve(Buffer.concat(chunks)));
  });
  const navy='#0B1B3A', blue='#2D55C4', muted='#50617C';
  function text(value,x,y,width,size=11,color=navy,bold=false,align='left') {
    doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).fillColor(color)
      .text(String(value),x,y,{width,align,lineGap:2});
  }
  const right = (value,y,size,color,bold)=>text(value,287,y,262,size,color,bold,'right');
  const rule = y=>doc.rect(46,y,503,0.7).fill('#D9E1F0');
  doc.rect(0,0,596,6).fill(blue);
  doc.save().translate(44,42).scale(0.55);
  for (const [color,path] of logo) doc.path(path).fill(color);
  doc.restore();
  right(mode==='test'?'TEST INVOICE':'INVOICE',43,22,navy,true);
  right(number,72,11,blue,true);
  rule(104);
  text('ACCOUNT',46,128,235,9,blue,true);
  text(email || 'SiteIntel account',46,148,246,10,navy,true);
  text(host || order.domainIds?.[0] || 'Website',46,202,246,10,muted);
  right(status,125,15,status==='Paid'?'#08735B':blue,true);
  if (paidAt) right('Paid on '+date(paidAt),152,10,muted);
  if (refundedAt) right('Refunded on '+date(refundedAt),171,10,muted);
  doc.rect(46,265,503,34).fill(navy);
  text('DESCRIPTION',60,277,200,9,'white',true);
  text('QTY',328,277,44,9,'white',true);
  text('AMOUNT',398,277,136,9,'white',true,'right');
  text(p.name,60,321,253,13,navy,true);
  text('1',334,321,35);
  text(money(p.listAmountPaise ?? p.amountPaise),398,321,136,11,navy,true,'right');
  const period = grant?.expiresAt ? date(grant.startsAt)+' to '+date(grant.expiresAt) :
    p.validityDays ? p.validityDays+' days' : p.code==='site_audit'?'Single audit credit':'';
  if (period) text((audit?'Analytics: ':'')+period,60,344,450,10,muted);
  if (audit) text('Audit pack: '+date(audit.startsAt)+' to '+date(audit.expiresAt),60,360,450,10,muted);
  rule(379);
  let y=402;
  function line(label,value) {
    text(label,245,y,165,11,muted);
    right(value,y,11,navy,true);
    y+=27;
  }
  if (p.creditPaise) line('Analytics upgrade credit','- '+money(p.creditPaise));
  if (refund) line('Amount paid',money(p.amountPaise));
  if (refund) line('Refund','- '+money(refund));
  doc.rect(230,y,319,46).fill('#EDF3FF');
  text(refund?'Net paid':'Total paid',245,y+15,135,12,blue,true);
  text(money(p.amountPaise-refund),380,y+14,154,14,blue,true,'right');
  rule(565);
  text('PAYMENT DETAILS',46,589,250,9,blue,true);
  let baseline=615;
  for (const [label,value] of [['Razorpay payment ID',paymentId],['Order ID',providerId]]) {
    if (!value) continue;
    text(label,46,baseline,140,10,muted);
    text(value,186,baseline,363,10);
    baseline+=34;
  }
  if (order.upgradeReview && !refund) text('Payment received. Access is under review.',46,696,490,11,blue);
  rule(750);
  text('SiteIntel',46,771,140,11,navy,true);
  text('Computer-generated payment invoice',155,772,394,10,muted,false,'right');
  doc.end();
  return result;
}
