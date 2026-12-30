export type LanguageWords = Readonly<
  Record<
    | 'stopWords'
    | 'extraStopWords'
    | 'filler'
    | 'placeLead'
    | 'request'
    | 'joining'
    | 'nameFunction'
    | 'organization',
    readonly string[]
  >
>;
