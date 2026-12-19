import { notFound } from 'next/navigation';
import Viewer from '@/components/Viewer';
import { isSlug } from '@/lib/validate';

const titleOf = (slug) => slug.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export async function generateMetadata({ params }) {
  const { slug } = await params;
  return { title: isSlug(slug) ? `${titleOf(slug)}, interior review` : 'Not found' };
}

export default async function ProjectPage({ params }) {
  const { slug } = await params;
  if (!isSlug(slug)) notFound();
  return <Viewer slug={slug} title={titleOf(slug)} />;
}
