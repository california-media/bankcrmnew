// CloudFront Function (viewer request, runtime cloudfront-js-2.0) for the website
// mysilah.ae / www.mysilah.ae. It does what the Hostinger .htaccess did:
//   1. /page.html            → 301 to /page (query kept)
//   2. the 9 product pages   → the copy the backend builds with the products inside
//                              (services/websitePages.service.js writes _built/<page>.html)
//   3. /blogs/, /blog/<any>, /terms/ … → their .html file
//   4. /page (no dot)        → /page.html
// Anything that is not in the bucket comes back as the 404 page (CloudFront error response).

var BUILT_PAGES = /^\/(credit-cards-in-uae|personal-loans-in-uae|auto-loan-in-uae|mortgage-loan-in-uae|business-loans-in-uae|pos-loans-in-uae|current-account-in-uae|savings-accounts-in-uae|business-accounts-in-uae)\/?$/;

// Hostinger's clean links that end in a slash or have a sub path.
// (/loans and /credit-cards pointed to files that are not on the site: 404, as before.)
var CLEAN_PAGES = [
  [/^\/blogs\/?$/, '/blogs.html'],
  [/^\/blog(\/.*)?$/, '/blog.html'],
  [/^\/terms\/?$/, '/terms.html'],
  [/^\/privacy-policy\/?$/, '/privacy-policy.html'],
  [/^\/cookie-policy\/?$/, '/cookie-policy.html'],
  [/^\/data-policy\/?$/, '/data-policy.html'],
];

function queryString(qs) {
  var parts = [];
  for (var key in qs) {
    var item = qs[key];
    if (item.multiValue) {
      for (var i = 0; i < item.multiValue.length; i++) parts.push(key + '=' + item.multiValue[i].value);
    } else {
      parts.push(item.value === '' ? key : key + '=' + item.value);
    }
  }
  return parts.length ? '?' + parts.join('&') : '';
}

function handler(event) {
  var request = event.request;
  var uri = request.uri;

  var html = uri.match(/^\/(.+)\.html$/i);
  if (html) {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: { value: '/' + html[1] + queryString(request.querystring) },
        'cache-control': { value: 'max-age=3600' },
      },
    };
  }

  var built = uri.match(BUILT_PAGES);
  if (built) {
    request.uri = '/_built/' + built[1] + '.html';
    return request;
  }

  for (var i = 0; i < CLEAN_PAGES.length; i++) {
    if (CLEAN_PAGES[i][0].test(uri)) {
      request.uri = CLEAN_PAGES[i][1];
      return request;
    }
  }

  if (uri !== '/' && uri.indexOf('.') === -1 && uri.charAt(uri.length - 1) !== '/') {
    request.uri = uri + '.html';
  }
  return request;
}
