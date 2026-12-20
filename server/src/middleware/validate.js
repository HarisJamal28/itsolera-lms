import { HttpError } from '../lib/errors.js';

/** validate({ body, query, params }) with zod schemas. Parsed values land on req.valid. */
export const validate = ({ body, query, params } = {}) => (req, _res, next) => {
  const valid = {};
  const run = (schema, data, key) => {
    const r = schema.safeParse(data);
    if (!r.success) {
      throw new HttpError(400, 'validation_error', 'Some fields are invalid.',
        r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    valid[key] = r.data;
  };
  if (params) run(params, req.params, 'params');
  if (query) run(query, req.query, 'query');
  if (body) run(body, req.body ?? {}, 'body');
  req.valid = valid;
  next();
};
