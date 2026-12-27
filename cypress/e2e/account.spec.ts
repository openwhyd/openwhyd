// fails if another element (e.g. the text of the dialog) covers the link
const shouldBeClickable = ($link: JQuery<HTMLElement>) => {
  const { left, top, width, height } = $link[0].getBoundingClientRect();
  const topElement = $link[0].ownerDocument.elementFromPoint(
    left + width / 2,
    top + height / 2,
  );
  expect(topElement).to.equal($link[0]);
};

context('Openwhyd account', () => {
  it('can be deleted', function () {
    cy.loginAsAdmin();
    cy.visit('/settings');

    // user is logged in
    cy.get('body').should('not.have.text', 'Sign up');

    cy.contains('Got it!').click(); // click on the cookie banner, so it does not hide the "Delete your account" link

    cy.contains('Delete your account').click({ force: true });
    cy.get('.dlg').should('be.visible');

    cy.contains('Download my data')
      .should('have.attr', 'href')
      .then((href) => cy.request(`${href}`))
      .its('body.profile.email')
      .should('be.a', 'string');

    cy.contains('Download my data').should(shouldBeClickable);
    cy.contains('Delete my account').click();
    cy.contains('Your profile and playlists will be deleted permanently!');
    cy.contains('Download my data').should(shouldBeClickable);
    cy.contains('Delete my data now!').click();
    cy.contains('Your Openwhyd account was deleted');

    // user is NOT logged in
    cy.visit('/');
    cy.contains('Sign up');
  });
});
