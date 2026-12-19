type Result = { subtype: string; is_error: boolean; result?: string };

// Only retain completed text when explicitly requested for a single JSON object.
export class EarlierResults {
  readonly answers: string[] = [];
  #last?: string;
  observe(row: Result) {
    if (this.#last !== undefined) this.answers.push(this.#last);
    this.#last =
      row.subtype === "success" && !row.is_error ? row.result : undefined;
  }
}
