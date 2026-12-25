import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Agent, MockAgent } from 'undici';
import amqp from 'amqplib';
import mongoose from 'mongoose';
import { crawlPage } from '../site-audit/engine/audit/crawlPage.js';
import { runPageReporters } from '../site-audit/engine/audit/issueChecks.js';

test('crawler extracts links, HTML entities, headings and SEO issues without network access', async t => {
  const origin = 'https://example.com';
  const transport = new Agent();
  transport.dispatch = transport.dispatch.bind(transport);
  const agent = new MockAgent({agent:transport});
  agent.disableNetConnect();
  t.after(() => agent.close());
  agent.get(origin).intercept({ path:'/' }).reply(200,
    '<html><head><title>Research &amp; development</title><meta name="robots" content="noindex"></head>' +
    '<body><h1>Example</h1><a href="/next">Next</a><img src="/logo.png"></body></html>',
    { headers:{ 'content-type':'text/html' } });
  t.mock.method(Agent.prototype,'dispatch',agent.dispatch.bind(agent));
  const page = await crawlPage(origin + '/',0,false,{ ready:()=>true, recovered:()=>{} });
  assert.equal(page.title,'Research & development');
  assert.equal(page.h1Count,1);
  assert.equal(page.links.length,1);
  const issues = runPageReporters(page).map(row=>row.issueType);
  assert.ok(issues.includes('noindex-page'));
  assert.ok(issues.includes('images-missing-alt'));
  agent.assertNoPendingInterceptors();
});

test('analytics worker acknowledges replay and publishes a Redis dashboard update', async t => {
  for (const [key,value] of Object.entries({ RABBITMQ_URL:'amqp://example.invalid', VALKEY_URL:'redis://127.0.0.1:1' })) {
    const prior = process.env[key];
    t.after(()=>{ if (prior === undefined) delete process.env[key]; else process.env[key]=prior; });
    process.env[key]=value;
  }
  const { redisClient, ANALYTICS_UPDATE_CHANNEL } = await import('../config/redis.js');
  const { startAnalyticsConsumer, ANALYTICS_QUEUE } = await import('../worker/service/analyticsConsumer.service.js');
  const channel = Object.assign(new EventEmitter(), {
    assertQueue:t.mock.fn(), assertExchange:t.mock.fn(), bindQueue:t.mock.fn(), prefetch:t.mock.fn(),
    consume:t.mock.fn(), ack:t.mock.fn(), nack:t.mock.fn(), sendToQueue:t.mock.fn()
  });
  const connection = Object.assign(new EventEmitter(),{createChannel:async()=>channel});
  t.mock.method(amqp,'connect',async()=>connection);
  t.mock.method(redisClient,'connect',async()=>{});
  const publish = t.mock.method(redisClient,'publish',async()=>1);
  t.mock.method(mongoose.connection,'collection',name=>{
    assert.equal(name,'billing_outbox');
    return {findOne:async()=>null};
  });
  await startAnalyticsConsumer();
  const [queue,consume] = channel.consume.mock.calls[0].arguments;
  assert.equal(queue,ANALYTICS_QUEUE);
  const msg = {content:Buffer.from(JSON.stringify({outboxId:'completed',domainId:'fixture'}))};
  await consume(msg);
  assert.equal(channel.ack.mock.calls[0].arguments[0],msg);
  const [topic,body] = publish.mock.calls[0].arguments;
  assert.equal(topic,ANALYTICS_UPDATE_CHANNEL);
  assert.equal(JSON.parse(body).domainId,'fixture');
  await consume({content:Buffer.from('{')});
  assert.equal(channel.nack.mock.callCount(),1);
});
