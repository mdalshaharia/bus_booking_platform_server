export const notFound = (req, res) => {
    res.status(404).json({
        error: {
            code: "NF_ROUTE",
            message: "Route not found",
            requestId: req.requestId,
            traceId: req.traceId,
        },
    });
};
//# sourceMappingURL=not-found.js.map