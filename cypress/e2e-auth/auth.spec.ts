context('Openwhyd with auth0', () => {
  it('redirects to a auth0 domain to sign up', function () {
    cy.visit('/');
    cy.intercept('GET', /auth0\.com/, { statusCode: 200, body: 'OK' }); // workaround timeout issue when navigating to auth0.com
    cy.get('#signup').click();
    cy.url().should('include', 'auth0.com/');
  });

  // note: GET /login is handled by Auth0
  ['/login', '/api/login'].forEach((url) => {
    it(`forbids legacy login through POST ${url}`, function () {
      cy.fixture('users.js').then(({ admin }) => {
        cy.request({
          method: 'POST',
          url,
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
});
