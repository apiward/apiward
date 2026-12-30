const BLOCK = 8192;

/**
 * Keys for a map of texts that can be long, such as pointers. For texts above 16,383 characters, V8 takes the length as
 * the hash, so a map compares all that have the same length with each other. Here a long text becomes a number: that of
 * its last block, after the blocks before it. Unlike with a hash, two texts never share one.
 */
export class LongKeys {
  private readonly blocks = new Map<string, number>();

  of(text: string): string | number {
    if (text.length <= BLOCK) return text;
    let id = -1;
    for (let at = 0; at < text.length; at += BLOCK) {
      const block = `${id} ${text.slice(at, at + BLOCK)}`;
      let next = this.blocks.get(block);
      if (next === undefined) this.blocks.set(block, (next = this.blocks.size));
      id = next;
    }
    return id;
  }
}
