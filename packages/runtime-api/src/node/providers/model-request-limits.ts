// Native Responses histories include tool results and inline screenshots. Keep
// one bounded request budget across the HTTP broker, pool and private worker.
export const MODEL_REQUEST_MAX_BYTES = 32 * 1048576;
// The private envelope also carries the admitted account binding.
export const MODEL_WORKER_ENVELOPE_MAX_BYTES = MODEL_REQUEST_MAX_BYTES + 1048576;
