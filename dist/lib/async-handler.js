export function asyncHandler(handler) {
    return (req, res, next) => {
        handler(req, res).catch(next);
    };
}
//# sourceMappingURL=async-handler.js.map