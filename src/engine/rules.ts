/** The sections of the standards that the engine cites. */
export interface Rule {
  label: string;
  title: string;
  url: string;
}

const rule = (rfc: number, section: string, title: string): Rule => ({
  label: `RFC ${rfc} §${section}`,
  title,
  url: `https://www.rfc-editor.org/rfc/rfc${rfc}.html#section-${section}`,
});

export const RULES = {
  store: rule(9111, "3", "Storing Responses in Caches"),
  authorization: rule(9111, "3.5", "Storing Responses to Authenticated Requests"),
  reuse: rule(9111, "4", "Constructing Responses from Caches"),
  vary: rule(9111, "4.1", "Calculating Cache Keys with the Vary Header Field"),
  fresh: rule(9111, "4.2", "Freshness"),
  lifetime: rule(9111, "4.2.1", "Calculating Freshness Lifetime"),
  heuristic: rule(9111, "4.2.2", "Calculating Heuristic Freshness"),
  age: rule(9111, "4.2.3", "Calculating Age"),
  stale: rule(9111, "4.2.4", "Serving Stale Responses"),
  validate: rule(9111, "4.3", "Validation"),
  sendValidation: rule(9111, "4.3.1", "Sending a Validation Request"),
  receiveValidation: rule(9111, "4.3.2", "Handling a Received Validation Request"),
  validationResponse: rule(9111, "4.3.3", "Handling a Validation Response"),
  freshen: rule(9111, "4.3.4", "Freshening Stored Responses upon Validation"),
  ageHeader: rule(9111, "5.1", "Age"),
  cacheControl: rule(9111, "5.2", "Cache-Control"),
  requestDirectives: rule(9111, "5.2.1", "Request Directives"),
  reqMaxAge: rule(9111, "5.2.1.1", "max-age (request)"),
  reqMaxStale: rule(9111, "5.2.1.2", "max-stale (request)"),
  reqMinFresh: rule(9111, "5.2.1.3", "min-fresh (request)"),
  reqNoCache: rule(9111, "5.2.1.4", "no-cache (request)"),
  reqNoStore: rule(9111, "5.2.1.5", "no-store (request)"),
  maxAge: rule(9111, "5.2.2.1", "max-age"),
  mustRevalidate: rule(9111, "5.2.2.2", "must-revalidate"),
  noCache: rule(9111, "5.2.2.4", "no-cache"),
  noStore: rule(9111, "5.2.2.5", "no-store"),
  private: rule(9111, "5.2.2.7", "private"),
  proxyRevalidate: rule(9111, "5.2.2.8", "proxy-revalidate"),
  public: rule(9111, "5.2.2.9", "public"),
  sMaxage: rule(9111, "5.2.2.10", "s-maxage"),
  extensions: rule(9111, "5.2.3", "Extension Directives"),
  expires: rule(9111, "5.3", "Expires"),
  pragma: rule(9111, "5.4", "Pragma"),
  setCookie: rule(9111, "7.3", "Caching of Sensitive Information"),
  etag: rule(9110, "8.8.3", "ETag"),
  varyField: rule(9110, "12.5.5", "Vary"),
  ifNoneMatch: rule(9110, "13.1.2", "If-None-Match"),
  statusCodes: rule(9110, "15.1", "Overview of Status Codes"),
  serverError: rule(9110, "15.6", "Server Error 5xx"),
  swr: rule(5861, "3", "The stale-while-revalidate Cache-Control Extension"),
  sie: rule(5861, "4", "The stale-if-error Cache-Control Extension"),
  immutable: rule(8246, "2", "The Immutable Cache-Control Extension"),
  targetedSyntax: rule(9213, "2.1", "Targeted fields: Syntax"),
  targeted: rule(9213, "2.2", "Targeted fields: Cache Behavior"),
  targetedFreshness: rule(9213, "2.3", "Interaction with HTTP Freshness"),
} satisfies Record<string, Rule>;
