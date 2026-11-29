export const accountBootstrap = (overrides = {}) => ({
  authProtocolVersion: 3,
  playProtocolVersion: 3,
  phase: "coexistence",
  guestPlayEnabled: true,
  accountPlayEnabled: true,
  accountServicesAvailable: true,
  maintenance: false,
  ...overrides,
});

export const guestBootstrap = (overrides = {}) => accountBootstrap({
  phase: "guest_only",
  accountPlayEnabled: false,
  accountServicesAvailable: false,
  ...overrides,
});
