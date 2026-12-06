import type { Metadata } from "next";
import { SearchScreen } from "@/components/search/SearchScreen";
import { parseSearch } from "@/components/search/search-query";

export const metadata: Metadata = {
  title: "Search",
  robots: { index: false, follow: false },
};

type Params = { [key: string]: string | string[] | undefined };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  return <SearchScreen query={parseSearch(await searchParams)} />;
}
