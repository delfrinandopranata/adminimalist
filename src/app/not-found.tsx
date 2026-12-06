import Link from "next/link";

export default function NotFound() {
  return <main><h1>Not found</h1><p>This page does not exist or you do not have access to it.</p><Link href="/">Home</Link></main>;
}
