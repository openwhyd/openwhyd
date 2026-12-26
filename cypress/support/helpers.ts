// Served by the app under test: tests must not depend on a remote host to play it.
// 127.0.0.1 instead of localhost: a track URL on the app's own origin would be
// handled as an internal link, not as an external track.
export const SAMPLE_MP3_URL =
  'http://127.0.0.1:8080/html/test-resources/sample-15s.mp3';

// cf https://stackoverflow.com/a/73955233/592254
export function repeatRequest({ url, until }) {
  const maxAttempts = 10;
  const delay = 200;
  const action = () => cy.request(url).then(until);
  let chain = action();
  for (let i = 0; i < maxAttempts; i++) {
    chain = chain.then((foundMatch) => {
      if (!foundMatch) {
        cy.wait(delay);
        return action();
      }
    });
  }
  return chain.then((foundMatch) => assert.isTrue(foundMatch));
}

export function createPlaylist({
  userId,
  name,
  imagePath,
}: {
  userId: string;
  name: string;
  imagePath?: string;
}) {
  cy.visit(`/u/${userId}/playlists`); // user's playlists page
  cy.get('body').contains('+ New Playlist').click();
  cy.get('form[id="playlistForm"] input[name="name"]').type(name);
  if (imagePath) {
    cy.get('body').contains('Add/set playlist cover image').click();
    cy.get('input[type="file"]').attachFile(imagePath); // to upload the file}
  }
  cy.get('body').contains('Save').click();
  cy.get('body').should('not.contain.text', 'Save'); // wait for dialog to disappear
}

export function changePlaylistImage({ imagePath }) {
  cy.get('.btnEditPlaylist').contains('Edit').click();
  cy.get('body')
    .contains('Add/set playlist cover image')
    .should('be.visible') // to wait for upload scripts to load and init propertly on the page
    .click();
  cy.get('input[type="file"]').attachFile(imagePath); // to upload the file
  cy.get('body').contains('Save').click();
  cy.get('body').should('not.contain.text', 'Save'); // wait for dialog to disappear
}

export function goToPlaylist({ userId, playlistId }) {
  return cy.visit(`/u/${userId}/playlist/${playlistId}`);
}

export function deletePlaylist({ userId, playlistId }) {
  goToPlaylist({ userId, playlistId });
  cy.get('.btnEditPlaylist').contains('Edit').click();
  cy.get('body')
    .contains('Delete playlist')
    .should('be.visible') // to wait for upload scripts to load and init propertly on the page
    .click();
  cy.get('body').should('not.contain.text', 'Save'); // wait for dialog to disappear
}

export function playlistShouldExist({ userId, playlistName }) {
  cy.visit(`/u/${userId}/playlists`);
  return cy.get('body').contains(playlistName).should('be.visible');
}

export function playlistShouldNotExist({ userId, playlistName }) {
  cy.visit(`/u/${userId}/playlists`);
  return cy.get('body').should('not.contain', playlistName);
}

export function playlistShouldHaveCustomImage({ userId, playlistId }) {
  return cy
    .request({
      url: `/img/playlist/${userId}_${playlistId}?remoteOnly=1`,
      retryOnStatusCodeFailure: true,
    })
    .should('have.property', 'status', 200);
}

export function playlistShouldHaveNoImage({ userId, playlistId }) {
  return cy
    .request({
      url: `/img/playlist/${userId}_${playlistId}?remoteOnly=1`,
      failOnStatusCode: false,
    })
    .should('have.property', 'status', 404);
}

// loads the image in the browser, to check the size it was resized to
export function imageShouldMeasure(url: string, width: number, height: number) {
  cy.window()
    .then(
      (win) =>
        new Cypress.Promise<number[]>((resolve, reject) => {
          const img = new win.Image();
          img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
          img.onerror = () => reject(new Error(`could not load image: ${url}`));
          img.src = `${url}?_t=${Date.now()}`;
        }),
    )
    .should('deep.equal', [width, height]);
}
