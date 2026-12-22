import { isDeepStrictEqual } from 'node:util';
import { initialProducts } from './catalog.config.js';

export function needsRevision(last, item, custom = false) {
  if (!last) return true;
  if (isDeepStrictEqual(last, item)) return false;
  if (!custom) {
    if (last.version > item.version) return false;
    const preview = initialProducts.find(product => product.code === item.code);
    if (!isDeepStrictEqual(last, preview)) {
      throw Error('Custom revision detected for ' + item.code + '. Review before publishing.');
    }
  }
  if (item.version <= last.version) throw Error('Increase the version for ' + item.code);
  return true;
}
