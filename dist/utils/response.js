export class AppError extends Error {
  constructor(status, code, message, fields = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export function ok(res, data, meta = null, status = 200) {
  const body = { success: true, data };
  if (meta) body.meta = meta;
  return res.status(status).json(body);
}

export function fail(res, status, code, message, fields = null) {
  const error = { code, message };
  if (fields) error.fields = fields;
  return res.status(status).json({ success: false, error });
}

export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function parseZod(schema, payload) {
  const result = schema.safeParse(payload);
  if (!result.success) {
    const fields = result.error.issues.map((i) => ({
      field: i.path.join('.') || 'body',
      message: i.message,
    }));
    throw new AppError(422, 'VALIDATION_ERROR', fields[0]?.message || 'Validation failed', fields);
  }
  return result.data;
}
