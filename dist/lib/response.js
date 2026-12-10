export function sendSuccess(res, data, options = {}) {
    res.status(options.statusCode ?? 200).json({
        data,
        meta: {
            ...options.meta,
            requestId: res.req.requestId,
        },
    });
}
//# sourceMappingURL=response.js.map