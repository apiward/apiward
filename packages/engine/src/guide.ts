/**
 * The address of a guide on the website, and of a place in it. Released versions keep the
 * addresses that they were made with, so a guide or a heading with a link can't just get another name.
 */
export const guide = (name: string, place?: string): string => `https://apiward.github.io/apiward/guides/${name}.html${place === undefined ? "" : `#${place}`}`;
