// CloudFront Function (viewer request, runtime cloudfront-js-2.0) for the portal
// app.mysilah.ae. It does what the Hostinger .htaccess (frontend/public/.htaccess) did:
//   1. /join and /join/<code> → join.html (agent invite landing page)
//   2. app pages (/leads/123, /login …, no file extension) → index.html (the React app)
//   3. files (/assets/…, /logo.png, /.well-known/…) → served as they are
// A path with a dot that is not a file (a token in a link) comes back as index.html
// through the CloudFront error response, like Hostinger sent index.html for it.

// portal.mysilah.ae is a temporary address for checking the AWS copy: search
// engines are told not to crawl it (app.mysilah.ae is unchanged).
var HIDDEN_HOSTS = { 'portal.mysilah.ae': true };

function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var host = request.headers.host ? request.headers.host.value : '';

  if (uri === '/robots.txt' && HIDDEN_HOSTS[host]) {
    request.uri = '/robots-hidden.txt';
    return request;
  }

  if (/^\/join(\/.*)?$/.test(uri)) {
    request.uri = '/join.html';
    return request;
  }

  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (uri.indexOf('/.well-known/') !== 0 && last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
