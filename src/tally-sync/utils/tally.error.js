export class TallyError extends Error {
  constructor(message, { code, status, requestId, cause, data } = {}) {
    super(message, { cause });
    this.name = "TallyError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.data = data;
  }
}
