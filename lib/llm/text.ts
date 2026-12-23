// House style for case names in everything the court speaks or shows.
//
// Model output drifts into markdown ("**Kato v. Uganda**") and reporter
// abbreviations ("v."), which read wrong both on screen and in a TTS voice —
// "in the case of Kato vs Uganda" is how the name should read and sound.

/**
 * "Art. 26" is written shorthand but must be read and shown in full —
 * "Article 26", never "art twenty-six". The plural is handled first so
 * "Arts. 26 and 27" becomes "Articles 26 and 27". Shared with the voice
 * normaliser: a token split can slip past the streaming normaliser, and the
 * voice must still say "Article".
 */
function expandArticles(text: string): string {
  return text
    .replace(/\barts\.?\s*(?=\d)/gi, "Articles ")
    .replace(/\bart\.?\s*(?=\d)/gi, "Article ");
}

export function normalizeCitations(text: string): string {
  return expandArticles(
    text
      .replace(/\*+/g, "")
      .replace(/\bv\.?(?=[\s,;:)\]}"'’—–-]|$)/gi, "vs")
      .replace(/\bvs\.(?=[\s)\]}"'’—–-]|$)/gi, "vs")
      // Statute shorthand reads aloud wrongly — spell it out so TTS says
      // "section 162", never "ss one six two". Models drop the period
      // ("s 162") as often as they keep it ("s. 162"); both are handled.
      .replace(/\bss\.?\s*(?=\d)/gi, "sections ")
      .replace(/(?<!['’])\bs\.?\s*(?=\d)/gi, "section ")
      .replace(/[ \t]{2,}/g, " ")
  );
}

const ROMAN_READINGS: Record<string, string> = {
  i: "one",
  ii: "two",
  iii: "three",
  iv: "four",
  v: "five",
  vi: "six",
  vii: "seven",
  viii: "eight",
  ix: "nine",
  x: "ten",
};

const SMALL_NUMBERS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const DECADES = ["hundreds", "tens", "twenties", "thirties", "forties", "fifties", "sixties", "seventies", "eighties", "nineties"];

const NUMBER_LABEL = /(?:(?<!['’])\b(?:articles?|sections?|ss?|chapters?|paragraphs?|rules?|regulations?|pages?|exhibits?|cap|no|ugx|ushs?|kshs?|usd)\.?\s+|[$£€]\s*)$/i;
const NUMBER_UNIT = /^\s*(?:(?:shillings?|dollars?|pounds?|euros?|percent)\b|%)/i;

function expandYears(text: string): string {
  // Models sometimes spell a citation year as a cardinal number. In speech,
  // make the legal year reading explicit while leaving amounts alone.
  text = text.replace(
    /\b(?:one|a) thousand nine hundred(?: and)? (twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](one|two|three|four|five|six|seven|eight|nine))?\b/gi,
    (match, tens: string, ones: string | undefined, offset: number) =>
      NUMBER_LABEL.test(text.slice(0, offset)) || NUMBER_UNIT.test(text.slice(offset + match.length))
        ? match
        : "nineteen " + tens.toLowerCase() + (ones ? " " + ones.toLowerCase() : "")
  );
  return text.replace(/\b(19|20)(\d{2})(s)?\b(?![.,]\d)/gi, (match, century: string, digits: string, plural: string | undefined, offset: number) => {
    if (NUMBER_LABEL.test(text.slice(0, offset)) || NUMBER_UNIT.test(text.slice(offset + match.length))) {
      return match;
    }
    const year = Number(digits);
    if (century === "20") {
      if (plural) return year === 0 ? "two thousands" : year % 10 === 0 ? "twenty " + DECADES[year / 10] : match;
      if (year === 0) return "two thousand";
      if (year < 10) return "two thousand and " + SMALL_NUMBERS[year];
      if (year < 20) return "twenty " + SMALL_NUMBERS[year];
      return "twenty " + (year % 10 ? TENS[Math.floor(year / 10)] + " " + SMALL_NUMBERS[year % 10] : TENS[year / 10]);
    }
    if (plural) return year % 10 === 0 ? "nineteen " + DECADES[year / 10] : match;
    if (year === 0) return "nineteen hundred";
    if (year < 10) return "nineteen oh " + SMALL_NUMBERS[year];
    if (year < 20) return "nineteen " + SMALL_NUMBERS[year];
    const tens = TENS[Math.floor(year / 10)];
    const ones = year % 10;
    return "nineteen " + (ones ? tens + " " + SMALL_NUMBERS[ones] : tens);
  });
}

/** Spell out spoken years and list numbers while preserving the written record. */
export function normalizeSpokenNumerals(text: string): string {
  const spoken = expandYears(expandArticles(text))
    .replace(/\bLtd\.?(?=\s+(?:v|vs)\.?\s)/gi, "Limited")
    .replace(/\bLtd\b/gi, "Limited")
    .replace(/\bKB\b/g, "K B")
    .replace(/\b(?:v|vs)\.?(?=[\s,;:)\]}"'’—–-]|$)/gi, "versus");
  return spoken.replace(
    /\((x|ix|viii|vii|vi|v|iv|iii|ii|i)\)/gi,
    (match, roman: string) => ROMAN_READINGS[roman.toLowerCase()] ?? match
  );
}

export type CitationNormalizer = {
  push: (delta: string) => string;
  flush: () => string;
};

/**
 * Streaming variant for token deltas. A delta can split mid-token ("v" here,
 * "." in the next frame), so a trailing "v"/"v."/"vs"/"vs." is held back
 * until the next delta proves it final — otherwise "v." + " Uganda" would be
 * normalised too late (or the "v" of a split "versus" mangled into "vs").
 */
export function createCitationNormalizer(): CitationNormalizer {
  let carry = "";
  return {
    push(delta: string): string {
      const combined = carry + delta;
      const m = /(?:['’]s?|\b(?:arts|art|vs|v|ss|s)\.?)\s*$/i.exec(combined);
      carry = m ? m[0] : "";
      const emit = carry ? combined.slice(0, combined.length - carry.length) : combined;
      return normalizeCitations(emit);
    },
    flush(): string {
      const out = normalizeCitations(carry);
      carry = "";
      return out;
    },
  };
}
