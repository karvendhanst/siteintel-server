import { Router } from 'express';
import { ApiError } from '../../../common/errors/ApiError.js';
import { listProducts } from '../services/catalog.service.js';

const router = Router();

router.get('/', async (_req, res) => {
  const products = await listProducts();
  res.set('Cache-Control', 'public, max-age=60').json({ success: true, data: products });
});

router.get('/:code', async (req, res) => {
  const code = req.params.code.toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(code)) throw ApiError.notFound('Product not found.');
  const [product] = await listProducts(code);
  if (!product) throw ApiError.notFound('Product not found.');
  res.set('Cache-Control', 'public, max-age=60').json({ success: true, data: product });
});

export default router;
