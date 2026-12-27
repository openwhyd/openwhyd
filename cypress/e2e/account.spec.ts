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

    cy.contains('Delete my account').click();
    cy.contains('Delete my data now!').click();
    cy.contains('Your Openwhyd account was deleted');

    // user is NOT logged in
    cy.visit('/');
    cy.contains('Sign up');
  });
});
