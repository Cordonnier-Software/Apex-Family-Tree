/** The public tree's API (#95). Mirrors services/publicTree on the server. */

export interface PublicTreeInfo {
  title: string;
  years: number;
  people: number;
  /** False only for an admin looking before it is switched on. */
  enabled: boolean;
  account_requests: boolean;
}

export interface PublicPersonSummary {
  id: string;
  name: string;
  lifespan: string | null;
}

export interface PublicFact {
  date: string | null;
  place: string | null;
}

export interface PublicSearchResult extends PublicPersonSummary {
  birth: PublicFact | null;
  death: PublicFact | null;
  spouses: PublicPersonSummary[];
}

export interface PublicSearchPage {
  data: PublicSearchResult[];
  page: number;
  total_pages: number;
  total_count: number;
}

export interface PublicEvent extends PublicFact {
  type: string;
  spouse?: PublicPersonSummary | null;
}

export interface PublicPerson extends PublicPersonSummary {
  surname: string | null;
  events: PublicEvent[];
  parents: { people: PublicPersonSummary[]; siblings: PublicPersonSummary[] }[];
  unions: { spouse: PublicPersonSummary | null; children: PublicPersonSummary[] }[];
}

export interface PublicTreeSettings {
  enabled: boolean;
  years: number;
  title: string;
  login_link: boolean;
  invite_requests: boolean;
  search_engines: boolean;
}

export interface PublicTreeStats {
  years: number;
  total: number;
  public: number;
  living: number;
  private: number;
  recent: number;
  no_dates: number;
  no_death_record: number;
}
