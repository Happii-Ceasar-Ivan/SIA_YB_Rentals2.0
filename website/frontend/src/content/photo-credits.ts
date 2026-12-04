export type PhotoCredit = {
  subject: string;
  author: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
};

// Empty until real or licensed photos are added (D-12). The footer hides the
// "Photo credits" list while this is empty.
export const PHOTO_CREDITS: PhotoCredit[] = [];
