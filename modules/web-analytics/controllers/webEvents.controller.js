import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import { buildWebQuery } from '../services/webQuery.service.js';
import {
  addConversion,
  buildEventCatalog,
  buildEventParams,
  buildParamValues,
  createDefinition,
  deleteDefinition,
  listConversions,
  listDefinitions,
  previewDefinition,
  removeConversion,
  requireWebsite,
  updateConversion,
  updateDefinition,
} from '../services/webEvents.service.js';

const send = (res, data, status = 200) => res.status(status).json({ success: true, data });

const scope = async (req) => {
  const access = await requireWebsite(req, req.params.domainId);
  return {
    domainId: access.website.domainId,
    since: access.policy?.since,
    ownerId: access.ownerId,
    userId: access.userId,
  };
};

export const getEventCatalog = asyncHandler(async (req, res) => {
  await requireWebsite(req, req.params.domainId);
  const query = await buildWebQuery({
    user: req.user,
    query: { ...req.query, domainId: req.params.domainId },
  });
  return send(res, await buildEventCatalog(query));
});

export const getEventParams = asyncHandler(async (req, res) => {
  const { domainId, since } = await scope(req);
  const eventName =
    typeof req.query.eventName === 'string' ? req.query.eventName.trim().toLowerCase() : '';
  return send(res, await buildEventParams(domainId, { since, eventName: eventName || null }));
});

export const getParamValues = asyncHandler(async (req, res) => {
  const { domainId } = await scope(req);
  return send(
    res,
    await buildParamValues(domainId, { param: req.query.param, type: req.query.type })
  );
});

export const getDefinitions = asyncHandler(async (req, res) => {
  const { domainId } = await scope(req);
  const query = await buildWebQuery({
    user: req.user,
    query: { ...req.query, domainId: req.params.domainId },
  });
  return send(res, await listDefinitions(domainId, query.currentRange));
});

export const postDefinition = asyncHandler(async (req, res) =>
  send(res, await createDefinition(await scope(req), req.body || {}), 201)
);

export const putDefinition = asyncHandler(async (req, res) =>
  send(res, await updateDefinition(await scope(req), req.params.id, req.body || {}))
);

export const removeDefinition = asyncHandler(async (req, res) =>
  send(res, await deleteDefinition(await scope(req), req.params.id))
);

export const postDefinitionPreview = asyncHandler(async (req, res) => {
  const { domainId, since } = await scope(req);
  return send(res, await previewDefinition(domainId, req.body || {}, since));
});

export const getConversions = asyncHandler(async (req, res) => {
  const { domainId } = await scope(req);
  const query = await buildWebQuery({
    user: req.user,
    query: { ...req.query, domainId: req.params.domainId },
  });
  return send(res, await listConversions(domainId, query.currentRange));
});

export const postConversion = asyncHandler(async (req, res) =>
  send(res, await addConversion(await scope(req), req.body || {}), 201)
);

export const patchConversion = asyncHandler(async (req, res) =>
  send(res, await updateConversion(await scope(req), req.params.eventName, req.body || {}))
);

export const deleteConversion = asyncHandler(async (req, res) =>
  send(res, await removeConversion(await scope(req), req.params.eventName))
);
