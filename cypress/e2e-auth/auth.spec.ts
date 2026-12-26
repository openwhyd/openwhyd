context('Openwhyd with auth0', () => {
  it('redirects to a auth0 domain to sign up', function () {
    cy.visit('/');
    cy.intercept('GET', /auth0\.com/, { statusCode: 200, body: 'OK' }); // workaround timeout issue when navigating to auth0.com
    cy.get('#signup').click();
    cy.url().should('include', 'auth0.com/');
  });

  it('forbids legacy login', function () {
    cy.fixture('users.js').then(({ admin }) => {
      cy.request({
        method: 'POST', // GET /login is handled by Auth0
        url: '/login',
        form: true,
        body: {
          action: 'login',
          ajax: 1,
          includeUser: 1,
          email: admin.email,
          md5: admin.md5,
        },
        failOnStatusCode: false,
      })
        .its('status')
        .should('equal', 404);
    });
  });
});
