import { accessMode } from './paymentScope.js';
﻿import mongoose from 'mongoose';
import { ApiError } from '../../../common/errors/ApiError.js';

export async function paymentHistory(ownerId, page = '1', domainId) {
  if (typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page)) throw ApiError.badRequest('Invalid page.');
  const size = 10;
  const rows = await mongoose.connection.collection('billing_orders')
    .find({ ownerId, key: new RegExp('^rzp_' + accessMode() + '_'),
      paymentMode: { $in: [accessMode(), null] }, ...(typeof domainId === 'string' && {domainIds:domainId}), state: { $in: ['paid', 'refunded'] } }, {
      projection: { _id: 0, domainIds: 1, paymentId: 1, providerId: 1, state: 1, paidAt: 1, refundedAt: 1,
        upgradeReview: 1, 'product.listAmountPaise': 1, 'product.creditPaise': 1, 'product.name': 1, 'product.amountPaise': 1, 'product.currency': 1 },
    })
    .sort({ createdAt: -1, _id: -1 }).skip((Number(page) - 1) * size).limit(size + 1).toArray();
  return { payments: rows.slice(0, size), hasMore: rows.length > size };
}
