export interface CasLoginResult {
  castgc: string;
  cookieExpiresAt: Date | null;
  /** Service ticket embedded in the post-login redirect, when present. */
  ticket?: string;
  redirectUrl?: string;
  service: string;
}

export interface CasValidationValid {
  status: 'valid';
  httpStatus: number;
  ticket: string;
  location: string;
  service: string;
}

export interface CasValidationInvalid {
  status: 'invalid';
  httpStatus: number;
  reason: 'login_form' | 'cookie_cleared' | 'http_error' | 'unexpected_page' | 'redirect_loop';
  message: string;
  cleared: boolean;
}

export interface CasValidationUnknown {
  status: 'unknown';
  httpStatus: number;
  reason: string;
  message: string;
}

export type CasValidation = CasValidationValid | CasValidationInvalid | CasValidationUnknown;

export interface CasIdentity {
  username: string;
  attributes: Record<string, string | string[]>;
}

export interface CasTicketValid extends CasIdentity {
  status: 'valid';
}

export interface CasTicketInvalid {
  status: 'invalid';
  code: string;
  message: string;
}

export type CasTicketValidation = CasTicketValid | CasTicketInvalid;

export interface CasLogoutResult {
  httpStatus: number;
  location?: string;
}
