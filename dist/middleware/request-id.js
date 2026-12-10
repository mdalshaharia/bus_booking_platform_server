import { randomUUID } from "node:crypto";
const MAX_HEADER_ID_LENGTH = 128;
function headerId(value, fallback) {
    if (!value)
        return fallback;
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_HEADER_ID_LENGTH ? trimmed : fallback;
}
export const requestId = (req, res, next) => {
    req.requestId = headerId(req.header("x-request-id"), randomUUID());
    req.traceId = headerId(req.header("x-trace-id"), req.requestId);
    res.setHeader("x-request-id", req.requestId);
    res.setHeader("x-trace-id", req.traceId);
    next();
};
//# sourceMappingURL=request-id.js.map