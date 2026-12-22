// Slurs aren't allowed anywhere on the site. The real word list isn't in this repo, so add your own
// patterns here.
const LETTERS = [["[àáâãäåāăąа]", "a"], ["[èéêëēĕėęеё]", "e"], ["[ìíîïĩīĭįıі]", "i"], ["[òóôõöøōŏőо]", "o"], ["[ùúûüũūŭů]", "u"]];
const LEET = [["[1!|]", "i"], ["[@4]", "a"], ["[3€]", "e"], ["0", "o"], ["[$5]", "s"], ["7", "t"]];
const SAFE = 'an ordinary phrase that contains one';   // ordinary words and phrases to let through
const ANYWHERE = 'exampleslur';               // blocked even inside a longer word
const WHOLE_WORD = '(^| )(examples?)( |$)';   // blocked only as a word of its own

const swap = (text, pairs) => pairs.reduce((t, [from, to]) => t.replace(new RegExp(from, 'g'), to), text);
export function hasSlur(text) {
  const plain = swap(text.normalize('NFKC').toLowerCase(), LETTERS);
  const spaced = swap(plain, [['[^a-z]+', ' '], [SAFE, ' ']]);
  const digits = swap(plain, LEET);   // 1 for i, 3 for e and so on
  const joined = swap(digits, [['\n', ' '], ['[^a-z0-9 ]+', ''], [SAFE, ' ']]);
  const split = swap(digits, [['[^a-z0-9]+', ' '], [SAFE, ' ']]);
  return new RegExp(ANYWHERE).test(joined) || new RegExp(ANYWHERE).test(split) || new RegExp(WHOLE_WORD).test(joined) || new RegExp(WHOLE_WORD).test(spaced);
}
