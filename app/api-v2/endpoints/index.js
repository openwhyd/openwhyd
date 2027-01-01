// @ts-check

/**
 * Endpoints of the API v2, cf docs/adding-api-v2-endpoints.md
 * @type {import('../types.ts').Endpoint[]}
 */
exports.endpoints = [require('./addComment.js'), require('./postTrack.js')];
