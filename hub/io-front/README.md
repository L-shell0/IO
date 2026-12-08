# IO Market front end

Deploy only the contents of `public-map/` to the case-sensitive `/IO/` document root.
The public map is a static HTML, CSS and JavaScript application. It reads
`public-map/data/market.json` and serves Three.js from the same site. The directory
is usable without WebGL. Testnet transaction receipts link out to the explorer.

`local-demo/` is the separate loopback-only payment demo. Keep it outside any public
document root. The public map cannot start, sign or settle payments.

The pinned Three.js 0.180.0 module and core files are from the official npm tarball.
Their MIT license is in `public-map/vendor/LICENSE`. Registry tarball integrity:
`sha512-o+qycAMZrh+TsE01GqWUxUIKR1AL0S8pq7zDkYOQw8GqfX8b8VoCKYUoHbhiX5j+7hr8XsuHDVU6+gkQJQKg9w==`.
