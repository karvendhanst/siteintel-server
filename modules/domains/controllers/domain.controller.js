import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import { DomainService } from '../services/domain.service.js';

export const listDomains = asyncHandler(async (req, res) => {
  const data = await DomainService.list(req);
  return res.status(200).json({ success: true, data });
});

export const registerDomain = asyncHandler(async (req, res) => {
  const data = await DomainService.register(req, req.validatedBody);
  return res.status(201).json({ success: true, data });
});

export const getDomain = asyncHandler(async (req, res) => {
  const data = await DomainService.getById(req, req.params.domainId);
  return res.status(200).json({ success: true, data });
});

export const updateDomain = asyncHandler(async (req, res) => {
  const data = await DomainService.update(req, req.params.domainId, req.validatedBody);
  return res.status(200).json({ success: true, data });
});

export const deleteDomain = asyncHandler(async (req, res) => {
  const data = await DomainService.remove(req, req.params.domainId);
  return res.status(200).json({ success: true, data });
});

export const verifyDomain = asyncHandler(async (req, res) => {
  const result = await DomainService.verify(req, req.params.domainId, req.validatedBody);
  return res.status(200).json({ success: true, data: result });
});

export const getDomainTrackingScript = asyncHandler(async (req, res) => {
  const data = await DomainService.getTrackingScript(req, req.params.domainId);
  return res.status(200).json({ success: true, data });
});

export const rotateDomainTrackingKey = asyncHandler(async (req, res) => {
  const data = await DomainService.rotateTrackingKey(req, req.params.domainId);
  return res.status(200).json({ success: true, data });
});
