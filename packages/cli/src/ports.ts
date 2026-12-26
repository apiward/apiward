/** Where each server listens if nobody says so. They differ, so that all can run at the same time. */
export const PORTS = { serve: 8080, mock: 4010, verify: 4020 } as const;
