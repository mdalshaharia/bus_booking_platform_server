import { AppError } from "../lib/errors.js";
function schemaError(issues) {
    return new AppError({
        code: "VAL_SCHEMA",
        message: "Request validation failed",
        httpStatus: 400,
        details: issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
        })),
        logLevel: "warn",
    });
}
export function parseQuery(schema, query) {
    const parsed = schema.safeParse(query ?? {});
    if (!parsed.success) {
        throw schemaError(parsed.error.issues);
    }
    return parsed.data;
}
export function validateBody(schema) {
    return (req, _res, next) => {
        const parsed = schema.safeParse(req.body ?? {});
        if (!parsed.success) {
            next(schemaError(parsed.error.issues));
            return;
        }
        req.body = parsed.data;
        next();
    };
}
export function validateParams(schema) {
    return (req, _res, next) => {
        const parsed = schema.safeParse(req.params);
        if (!parsed.success) {
            next(schemaError(parsed.error.issues));
            return;
        }
        next();
    };
}
//# sourceMappingURL=validate.js.map