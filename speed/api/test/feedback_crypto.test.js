import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFeedbackRecord, decodeFeedbackRecord } from '../src/distributed-feedback.js';
process.env.COGNITO_USER_POOL_ID='test-pool';
process.env.FEEDBACK_HMAC_KEY='ab'.repeat(32);
process.env.FEEDBACK_ENCRYPTION_KEY='cd'.repeat(32);
const user={sub:'synthetic-a'};
test('encrypts comments, does not include raw subject, and only returns own review',()=>{
    const r=makeFeedbackRecord({entityId:'mlb_12345',rating:5,comment:'synthetic private comment'},user);
    assert(!JSON.stringify(r).includes('synthetic private comment'));
    assert(!JSON.stringify(r).includes(user.sub));
    assert.equal(decodeFeedbackRecord(r,user).comment,'synthetic private comment');
    assert.throws(()=>decodeFeedbackRecord(r,{sub:'synthetic-b'}));
    assert.throws(()=>decodeFeedbackRecord({...r,rating:1},user));
});
test('invalid rating and missing identity rejected',()=>{
    assert.throws(()=>makeFeedbackRecord({entityId:'mlb_12345',rating:6},user));
    assert.throws(()=>makeFeedbackRecord({entityId:'mlb_12345',rating:3},null));
});
