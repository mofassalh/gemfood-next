import { MetadataRoute } from 'next'

// Set NEXT_PUBLIC_SITE_URL in Vercel once the real domain is connected
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gemfood-next.vercel.app').replace(/\/$/, '')

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: SITE, lastModified: new Date(), changeFrequency: 'weekly', priority: 1 },
    { url: `${SITE}/menu`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
    { url: `${SITE}/delivery`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${SITE}/about`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.6 },
    { url: `${SITE}/faq`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 },
  ]
}
