import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
function normalizeError(err) {
    if (err instanceof AppError)
        return err;
    const candidate = err;
    if (candidate?.code === 11000) {
        return new AppError({
            code: "CONFLICT_DUPLICATE",
            message: "A record with these details already exists",
            httpStatus: 409,
            logLevel: "warn",
        });
    }
    if (candidate?.type === "entity.too.large") {
        return new AppError({
            code: "VAL_PAYLOAD_TOO_LARGE",
            message: "Request body is too large",
            httpStatus: 413,
            logLevel: "warn",
        });
    }
    if (candidate?.type === "entity.parse.failed") {
        return new AppError({
            code: "VAL_JSON",
            message: "Malformed JSON body",
            httpStatus: 400,
            logLevel: "warn",
        });
    }
    return new AppError({
        code: "INT_UNEXPECTED",
        message: "Something went wrong",
        httpStatus: 500,
        logLevel: "error",
        cause: err,
    });
}
export const errorHandler = (err, req, res, next) => {
    if (res.headersSent) {
        next(err);
        return;
    }
    const appError = normalizeError(err);
    const unexpected = appError.code === "INT_UNEXPECTED";
    const stackFrames = unexpected && err instanceof Error && err.stack
        ? err.stack.split("\n").slice(1).join("\n")
        : undefined;
    const safeError = unexpected
        ? {
            type: err instanceof Error ? err.name : "UnknownError",
            stack: stackFrames,
        }
        : {
            code: appError.code,
            message: appError.message,
        };
    logger[appError.logLevel]({
        err: safeError,
        code: appError.code,
        requestId: req.requestId,
        traceId: req.traceId,
        route: req.originalUrl,
    }, "request failed");
    res.status(appError.httpStatus).json({
        error: {
            code: appError.code,
            message: appError.message,
            details: appError.details,
            requestId: req.requestId,
            traceId: req.traceId,
        },
    });
};
//# sourceMappingURL=error-handler.js.map