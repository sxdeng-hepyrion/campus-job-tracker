// Only stable error codes are persisted; external responses may contain credentials.
export function errorCode(error) {
  return /^[A-Z][A-Z0-9_]{2,60}$/.test(error.message) ? error.message : 'REQUEST_OR_PARSE_FAILED';
}
