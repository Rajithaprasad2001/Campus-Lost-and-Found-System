export class ApiError extends Error {
  // `code` is an optional machine-readable reason the client can branch on.
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export const ITEM_ALREADY_CLAIMED = 'ITEM_ALREADY_CLAIMED';
export const ITEM_REMOVED = 'ITEM_REMOVED';
export const itemRemovedError = () => new ApiError(409, 'This post was removed by an administrator.', ITEM_REMOVED);
export const itemAlreadyClaimedError = () => new ApiError(409, 'This item has already been claimed by another user.', ITEM_ALREADY_CLAIMED);
export const EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED';
export const EMAIL_DELIVERY_FAILED = 'EMAIL_DELIVERY_FAILED';
