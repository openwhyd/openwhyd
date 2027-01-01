// Tests to prevent regressions on playback of tracks.

import { SAMPLE_MP3_URL } from '../support/helpers';

/**
 * Forces the window to appear focused and visible, so that playback is not paused by Openwhyd's front-end.
 */
function forceFocus(win: Window) {
  cy.stub(win.document, 'hasFocus').returns(true);
  Object.defineProperty(win.document, 'visibilityState', {
    get: () => 'visible',
  });
  Object.defineProperty(win.document, 'hidden', { get: () => false });
}

context('Playback', () => {
  beforeEach(() => {
    cy.on('window:before:load', forceFocus);
  });

  it('should allow user to play a MP3 track', () => {
    cy.visit(`/fi/${encodeURIComponent(SAMPLE_MP3_URL)}`);

    // should open the playbar after the user clicks on the post
    cy.get(`.post a.thumb`).click();
    cy.get('#btnPlay').should('be.visible');

    // should play the track
    cy.get('#btnPlay.playing', { timeout: 10000 }).should('be.visible');

    cy.wait(1000); // TODO: get rid of this. cf https://github.com/openwhyd/openwhyd/pull/495/commits/7c0eddc9dc9e60fa163624d356837e1a111018d1

    // should pause the track when the user clicks on the play/pause button
    cy.get('#btnPlay').click();
    cy.get('#btnPlay').should('not.have.class', 'playing');
  });

  // TODO: find a way to re-enable this test, cf https://github.com/openwhyd/openwhyd/tasks/1f4fd90a-204d-4209-a8d4-7610bb47897f?session_id=b320967f-9916-47bf-8691-0215f99188c3
  it.skip('should allow user to play a Youtube track', () => {
    cy.visit('/yt/jI3YrVfOksE');

    // should open the playbar after the user clicks on the post
    cy.get(`.post a.thumb`).click();
    cy.get('#btnPlay').should('be.visible');

    // should play the track
    cy.get('#btnPlay.playing', { timeout: 10000 }).should('be.visible');

    cy.wait(1000); // TODO: get rid of this. cf https://github.com/openwhyd/openwhyd/pull/495/commits/7c0eddc9dc9e60fa163624d356837e1a111018d1

    // should pause the track when the user clicks on the play/pause button
    cy.get('#btnPlay').click();
    cy.get('#btnPlay').should('not.have.class', 'playing');
  });

  // skipped: Bandcamp serves a "Client Challenge" page to servers/bots, so the
  // stream URL can't be extracted. cf https://github.com/openwhyd/openwhyd/issues/983
  it.skip('should allow user to play a Bandcamp track', () => {
    cy.visit('/bc/harissa/rooftop');

    // should open the playbar after the user clicks on the post
    cy.get(`.post a.thumb`).click();
    cy.get('#btnPlay').should('be.visible');

    // should play the track
    cy.get('#btnPlay.playing', { timeout: 10000 }).should('be.visible');

    cy.wait(1000); // TODO: get rid of this. cf https://github.com/openwhyd/openwhyd/pull/495/commits/7c0eddc9dc9e60fa163624d356837e1a111018d1

    // should pause the track when the user clicks on the play/pause button
    cy.get('#btnPlay').click();
    cy.get('#btnPlay').should('not.have.class', 'playing');
  });

  it('should report right away that a Bandcamp track could not be played', () => {
    cy.intercept('GET', '/api/bandcampExtractor*', {
      body: { error: 'no stream URL found' },
    });
    cy.visit('/bc/harissa/rooftop');
    cy.get(`.post a.thumb`).click();

    // should not wait for the 12 seconds timeout, cf playTimeoutMs in whydPlayer.js
    cy.contains('we could not play', { timeout: 5000 }).should('be.visible');
  });

  context('with tracks that can not be loaded', () => {
    const BROKEN_MP3_URL = SAMPLE_MP3_URL.replace('sample-15s', 'missing'); // => HTTP 404

    const postTrack = (name: string, eId: string) =>
      cy.postDummyTracks(1, { name, eId });

    const shouldSkipTrack = (eId: string) => {
      // most recent tracks are listed first
      postTrack('Working track', `/fi/${SAMPLE_MP3_URL}`);
      postTrack('Broken track', eId);
      cy.visit('/u/000000000000000000000002'); // profile page of user 'dummy'
      cy.contains('.post', 'Broken track').find('a.thumb').click();

      // should not wait for Playem's timeout (at least 10 seconds)
      cy.get('#trackTitle', { timeout: 5000 }).should(
        'contain.text',
        'Working track',
      );
      cy.get('#btnPlay.playing').should('be.visible');
    };

    beforeEach(() => {
      // the browser rejects the promise returned by audio.play(), for these files
      cy.on(
        'uncaught:exception',
        (err) => !err.message.includes('no supported source'),
      );
      cy.fixture('users.js').then(({ dummy }) => cy.login(dummy));
    });

    it('should skip a broken MP3 track right away', () => {
      shouldSkipTrack(`/fi/${BROKEN_MP3_URL}`);
    });

    it('should skip a broken Jamendo track right away', () => {
      cy.intercept(/api\.jamendo\.com\/v3\.0\/tracks\/file/, {
        statusCode: 404,
      });
      shouldSkipTrack('/ja/1');
    });

    it('should stop after trying each track once, if they are all broken', () => {
      postTrack('Broken track 1', `/fi/${BROKEN_MP3_URL}?1`);
      postTrack('Broken track 2', `/fi/${BROKEN_MP3_URL}?2`);
      cy.visit('/u/000000000000000000000002'); // profile page of user 'dummy'

      const onError = cy.stub().as('onError');
      cy.window()
        .its('playem')
        .then((playem) => {
          playem.on('onError', onError);
          cy.spy(playem, 'stop').as('stop');
        });
      cy.contains('.post', 'Broken track 2').find('a.thumb').click();

      cy.get('@stop').should('have.been.calledOnce'); // never called if the player loops
      cy.get('@onError').should('have.been.calledTwice');
      cy.get('#btnPlay').should('not.have.class', 'playing');

      // should try all the tracks again when the user clicks on the play button
      cy.get('#btnPlay').click();
      cy.get('@stop').should('have.been.calledTwice');
      cy.get('@onError').should('have.callCount', 4);
      cy.get('#btnPlay').should('not.have.class', 'playing');
    });
  });
});
