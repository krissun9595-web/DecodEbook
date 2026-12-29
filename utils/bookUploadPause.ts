// This notice applies only to a new upload rejected before reservation.
// A generic 503 or an interrupted job may have a different billing outcome.
export const uploadPauseTitle = 'New book uploads are paused for system maintenance.';
export const uploadPauseDetail = 'This may take a few minutes. No credits were used. Please try again later.';
export const uploadPauseMessage = uploadPauseTitle + ' ' + uploadPauseDetail;
export const uploadPauseCode = 'BOOK_UPLOAD_PAUSED';

export class BookUploadPausedError extends Error {
  constructor() {
    super(uploadPauseMessage);
    this.name = 'BookUploadPausedError';
  }
}

// The legacy text transport wraps the proxy's JSON response in Error.message.
export function isLegacyUploadPause(message: unknown) {
  if (typeof message !== 'string') return false;
  try {
    return JSON.parse(message)?.code === uploadPauseCode;
  } catch {
    return false;
  }
}
