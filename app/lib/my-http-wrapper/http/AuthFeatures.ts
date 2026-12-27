import type { Express, Request } from 'express';

export type OpenwhydUser = {
  id: string;
  name: string;
  email: string;
  img: string;
  /** Username chosen during signup, if known. To be validated before storing it in our database. */
  handle?: string;
};

export interface AuthFeatures {
  injectExpressRoutes(app: Express, urlPrefix: string): void;
  getAuthenticatedUser(request: Request): OpenwhydUser;
  hasJustLoggedIn(request: Request): boolean;
  sendPasswordChangeRequest(email: string): Promise<void>;
  setUserHandle(
    userId: string,
    username: string,
  ): Promise<{ usernameTaken: boolean }>;
  setUserEmail(userId: string, email: string): Promise<void>;
  setUserProfileName(userId: string, email: string): Promise<void>;
  setUserPicture(userId: string, pictureUrl: string): Promise<void>;
  deleteUser(userId: string): Promise<void>;
}
