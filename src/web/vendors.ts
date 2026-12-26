/** Only differences stated in each vendor's own documentation. Checked on 26 December 2026. */
export const VENDORS: { name: string; facts: { text: string; url: string }[] }[] = [
  {
    name: "Cloudflare",
    facts: [
      { text: "Does not cache HTML or JSON by default. It decides by file extension.", url: "https://developers.cloudflare.com/cache/concepts/default-cache-behavior/" },
      { text: "With Origin Cache Control on, does not cache a response with Set-Cookie. With it off, may cache the response with the cookie removed.", url: "https://developers.cloudflare.com/cache/concepts/cache-control/" },
      { text: "Does not use Vary by default, except for Vary: Accept-Encoding, Vary for images, or where a cache rule turns it on.", url: "https://developers.cloudflare.com/cache/concepts/cache-control/" },
      { text: "Reads Cloudflare-CDN-Cache-Control first, then CDN-Cache-Control, then Cache-Control.", url: "https://developers.cloudflare.com/cache/concepts/cdn-cache-control/" },
      { text: "With no caching headers, keeps a 200 for 120 minutes and a 404 for 3 minutes, where the file type is cached at all.", url: "https://developers.cloudflare.com/cache/concepts/default-cache-behavior/" },
    ],
  },
  {
    name: "Fastly",
    facts: [
      { text: "Reads Surrogate-Control first, then s-maxage, max-age and Expires.", url: "https://www.fastly.com/documentation/guides/concepts/cache/cache-freshness" },
      { text: "Does not cache a response with Set-Cookie by default.", url: "https://www.fastly.com/documentation/guides/concepts/cache/cache-freshness" },
      { text: "In CDN services, an Authorization header in the request does not prevent caching.", url: "https://www.fastly.com/documentation/guides/concepts/cache/cache-freshness" },
      { text: "Uses a default lifetime of 2 minutes when no lifetime is sent. Services can change it.", url: "https://www.fastly.com/documentation/guides/concepts/cache/cache-freshness" },
    ],
  },
  {
    name: "Amazon CloudFront",
    facts: [
      { text: "With a minimum TTL above 0, caches for that long even when the origin sends no-cache, no-store or private.", url: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html" },
      { text: "Limits max-age and s-maxage to the maximum TTL you set, and uses the default TTL when no lifetime is sent.", url: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html" },
      { text: "Keys the cache on the domain and URL path. Request headers, cookies and query strings only count if a cache policy adds them.", url: "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/understanding-the-cache-key.html" },
    ],
  },
];
