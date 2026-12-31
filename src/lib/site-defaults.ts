/**
 * The brand and content the site starts with: the same as the Stage 15 migration's seed
 * (supabase/migrations/20261207220000_brand_content_cms.sql). Demo mode starts from it, and the public
 * site falls back to it whenever GET /site (or a page) can't be loaded, so nothing is ever blank.
 * Generated from the seeded database; keep the two in step when either changes.
 */
import type { BlogIndex, BlogPost, BlogPostPage, CmsPage, SiteContent } from './types'

type SeedPage = Omit<CmsPage, 'id' | 'updatedAt'>
type SeedPost = Omit<BlogPost, 'id' | 'updatedAt' | 'category' | 'coverUrl'> & { bodyHtml: string; categorySlug: string | null }

export const SITE_DEFAULTS: Omit<SiteContent, 'pages' | 'updatedAt'> = {
  siteName: "Roomsville",
  tagline: "Hotels, shortlets, guest houses and hostels, booked directly with the people who run them.",
  brand: {
    light: {
      primary: "#3b82f6",
      bg: "#eceef2",
      surface: "#ffffff",
      text: "#1e293b"
    },
    dark: {
      primary: "#4f8ff7",
      bg: "#0b0f17",
      surface: "#141a26",
      text: "#e1e6ee"
    }
  },
  promo: {
    enabled: true,
    message: "New: compare rooms side by side and save properties to your wishlist.",
    linkLabel: "Start browsing",
    linkHref: "/hotels",
    version: 1
  },
  footer: {
    about: "Hotels, shortlets, guest houses and hostels, booked directly with the people who run them.",
    columns: [
      {
        title: "Explore",
        links: [
          {
            label: "All properties",
            href: "/hotels"
          },
          {
            label: "Compare rooms",
            href: "/compare"
          },
          {
            label: "Your wishlist",
            href: "/wishlist"
          },
          {
            label: "Find a booking",
            href: "/booking"
          },
          {
            label: "Travel blog",
            href: "/blog"
          }
        ]
      },
      {
        title: "Company",
        links: [
          {
            label: "About us",
            href: "/about"
          },
          {
            label: "Help centre",
            href: "/help"
          },
          {
            label: "Contact",
            href: "/contact"
          }
        ]
      },
      {
        title: "Your account",
        links: [
          {
            label: "Sign in",
            href: "/login"
          },
          {
            label: "Create an account",
            href: "/register"
          },
          {
            label: "Profile",
            href: "/account"
          }
        ]
      }
    ],
    bottomText: "Roomsville. All rights reserved.",
    bottomLinks: [
      {
        label: "Privacy",
        href: "/privacy"
      },
      {
        label: "Terms",
        href: "/terms"
      },
      {
        label: "Staff sign-in",
        href: "/admin/login"
      }
    ]
  },
  logos: {
    light: null,
    dark: null
  },
  contact: {
    email: "",
    phone: "",
    address: ""
  }
}

export const DEFAULT_PAGES: SeedPage[] = [
  {
    slug: "account-bookings",
    kind: "app",
    isSystem: true,
    title: "My bookings",
    subtitle: "Stays booked while signed in to this account.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "account-delete",
    kind: "app",
    isSystem: true,
    title: "Delete profile",
    subtitle: "Permanently close your Roomsville account.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "account-notifications",
    kind: "app",
    isSystem: true,
    title: "Notifications",
    subtitle: "Updates about your bookings, payments and reviews, newest first.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "account-payment-methods",
    kind: "app",
    isSystem: true,
    title: "Payment methods",
    subtitle: "Cards you've paid with online. Pick the one you'd like to use by default.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "account-profile",
    kind: "app",
    isSystem: true,
    title: "Profile",
    subtitle: "Used to fill in bookings, receipts and confirmations.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "account-settings",
    kind: "app",
    isSystem: true,
    title: "Settings",
    subtitle: "Saved on your account, so they apply wherever you sign in.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "account-transactions",
    kind: "app",
    isSystem: true,
    title: "Transactions",
    subtitle: "Online payments and refunds for your bookings. Pay-at-the-property stays are settled there.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "blog",
    kind: "app",
    isSystem: true,
    title: "Travel notes",
    subtitle: "Guides, news and ideas for your next stay.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "compare",
    kind: "app",
    isSystem: true,
    title: "Compare rooms",
    subtitle: "Up to four rooms side by side.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "find-booking",
    kind: "app",
    isSystem: true,
    title: "Find your booking",
    subtitle: "Enter the reference from your confirmation and the email you booked with.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "wishlist",
    kind: "app",
    isSystem: true,
    title: "Your wishlist",
    subtitle: "Properties you saved for later.",
    hero: {},
    blocks: [],
    seoDescription: "",
    isPublished: true
  },
  {
    slug: "about",
    kind: "page",
    isSystem: true,
    title: "Good places to stay, booked directly",
    subtitle: "Hotels, shortlets, guest houses and hostels, run by their own people and booked directly.",
    hero: {
      eyebrow: "About us"
    },
    blocks: [
      {
        html: "<p>We started Roomsville to make booking a good place to stay as easy as finding one. Every property on the site is run by its own team, from hotels to one-apartment shortlets.</p><p>Prices come straight from the property, you see the full price before you book, and your booking goes to the property itself.</p>",
        type: "rich_text"
      },
      {
        type: "features",
        items: [
          {
            icon: "shield",
            text: "Room, child fees, extras and taxes are shown before you book. Nothing is added later.",
            title: "The full price up front"
          },
          {
            icon: "heart",
            text: "Our team checks each property before guests can book it.",
            title: "Chosen by people"
          },
          {
            icon: "clock",
            text: "Reserve holds the room for you while you fill in your details.",
            title: "Your room is held while you book"
          }
        ],
        title: "What you can count on"
      },
      {
        href: "/hotels",
        text: "Browse every property, compare rooms and save favourites for later.",
        type: "cta",
        label: "Browse properties",
        title: "Find your next stay"
      }
    ],
    seoDescription: "About Roomsville: hotels, shortlets, guest houses and hostels, with the full price shown before you book.",
    isPublished: true
  },
  {
    slug: "contact",
    kind: "page",
    isSystem: true,
    title: "Get in touch",
    subtitle: "Questions about a booking, a property or working with us? Send a message and we will reply by email.",
    hero: {
      eyebrow: "Contact"
    },
    blocks: [
      {
        text: "We usually reply within one working day. For a booking, add its reference so we can find it quickly.",
        type: "contact_form",
        title: "Send us a message"
      },
      {
        type: "faq",
        items: [
          {
            answer: "Open your booking with its reference and email under Find a booking. You can cancel there; the refund follows the property's cancellation terms.",
            question: "How do I change or cancel my booking?"
          },
          {
            answer: "Yes, at every property that offers it. The booking page shows which payment options it accepts.",
            question: "Can I pay at the property?"
          }
        ],
        title: "Before you write"
      }
    ],
    seoDescription: "Contact Roomsville about a booking, a property or a partnership.",
    isPublished: true
  },
  {
    slug: "help",
    kind: "page",
    isSystem: true,
    title: "Help centre",
    subtitle: "Answers to the questions guests ask us most.",
    hero: {
      eyebrow: "Help"
    },
    blocks: [
      {
        type: "faq",
        items: [
          {
            answer: "When you press Reserve the room is held for a few minutes (the booking page shows a countdown). Nobody else can book it in that time.",
            question: "How long is a room held for me?"
          },
          {
            answer: "No. You can book as a guest with your name, phone and email. With an account your bookings, receipts and saved properties stay in one place.",
            question: "Do I need an account to book?"
          },
          {
            answer: "It is shown straight after booking and sent to your email. You can open it again any time under Find a booking.",
            question: "Where is my confirmation?"
          }
        ],
        title: "Booking"
      },
      {
        type: "faq",
        items: [
          {
            answer: "With Pay now you pay by card when you book. With Pay at the property nothing is charged now; you pay there during your stay.",
            question: "When am I charged?"
          },
          {
            answer: "If you cancel within the property's free cancellation period, an online payment is refunded in full to the same card. Later cancellations follow the property's terms.",
            question: "How do refunds work?"
          }
        ],
        title: "Payments and refunds"
      },
      {
        href: "/contact",
        text: "Our team reads every message.",
        type: "cta",
        label: "Contact us",
        title: "Still need help?"
      }
    ],
    seoDescription: "Roomsville help: holds, bookings, payments and refunds.",
    isPublished: true
  },
  {
    slug: "privacy",
    kind: "page",
    isSystem: true,
    title: "Privacy policy",
    subtitle: "What we collect, why, and the choices you have.",
    hero: {
      eyebrow: "Legal"
    },
    blocks: [
      {
        html: "<h2>What we collect</h2><p>When you book we keep your name, email, phone and the details of your stay, and share them with the property you booked. With an account we also keep your profile, saved properties and settings.</p><h2>Payments</h2><p>Card payments are handled by our payment provider. We never see or store your full card number.</p><h2>Your choices</h2><p>You can update your profile, turn off offers and news, and delete your account at any time from your account settings. Bookings stay with the property as their records require.</p><h2>Contact</h2><p>Questions about your data? Write to us through the contact page.</p>",
        type: "rich_text"
      }
    ],
    seoDescription: "How Roomsville handles your personal data.",
    isPublished: true
  },
  {
    slug: "terms",
    kind: "page",
    isSystem: true,
    title: "Terms of use",
    subtitle: "The rules for booking through Roomsville.",
    hero: {
      eyebrow: "Legal"
    },
    blocks: [
      {
        html: "<h2>Bookings</h2><p>Your booking is a contract with the property. Roomsville passes it on and keeps a copy so you can manage it.</p><h2>Prices</h2><p>Prices are set by each property and shown in its currency, with taxes and fees, before you book.</p><h2>Cancellations</h2><p>Each property sets its own cancellation terms; they are shown before you book and on your confirmation.</p><h2>Reviews</h2><p>Only guests who stayed can review a property. Reviews are checked before they are published.</p>",
        type: "rich_text"
      }
    ],
    seoDescription: "Terms for booking stays through Roomsville.",
    isPublished: true
  }
]

export const DEFAULT_BLOG_CATEGORIES: { slug: string; name: string; description: string; sortOrder: number }[] = [
  {
    slug: "travel-guides",
    name: "Travel guides",
    description: "Where to go, when, and what to do once you are there.",
    sortOrder: 1
  },
  {
    slug: "hotel-news",
    name: "Property news",
    description: "New properties, new rooms and what changed this season.",
    sortOrder: 2
  }
]

export const DEFAULT_BLOG_POSTS: SeedPost[] = [
  {
    slug: "compare-rooms-side-by-side",
    title: "Compare rooms side by side",
    excerpt: "Our new compare view puts up to four rooms next to each other, from any property.",
    bodyHtml: "<p>Choosing between two rooms used to mean switching tabs. Now you can add up to four rooms to Compare and see them side by side: size, beds, who fits, amenities and the price for your dates.</p><p>Your list is kept in this browser, so it is still there when you come back.</p>",
    coverImage: null,
    coverAlt: "",
    categorySlug: "hotel-news",
    status: "published",
    publishedAt: "2026-12-03T09:00:00+00:00",
    authorName: "The Roomsville team"
  },
  {
    slug: "when-to-visit-zanzibar",
    title: "When to visit Zanzibar",
    excerpt: "Dry seasons, long rains and the months when the island is at its best.",
    bodyHtml: "<p>Zanzibar is warm all year, but the rains decide when it is at its best.</p><h2>June to October</h2><p>The long dry season: cooler evenings, calm seas and the busiest beaches.</p><h2>December to February</h2><p>Hot and mostly dry. A good time for diving, with clear water on the east coast.</p><h2>The rains</h2><p>March to May brings the long rains; many places close or offer their best prices.</p>",
    coverImage: "https://images.unsplash.com/photo-1586861635167-e5223aadc9fe?auto=format&fit=crop&w=1600&q=80",
    coverAlt: "A beach in Zanzibar",
    categorySlug: "travel-guides",
    status: "published",
    publishedAt: "2026-11-28T09:00:00+00:00",
    authorName: "The Roomsville team"
  },
  {
    slug: "three-days-in-valletta",
    title: "Three days in Valletta",
    excerpt: "A small capital with a big harbour: how to spend a long weekend in Malta's walled city.",
    bodyHtml: "<p>Valletta is small enough to cross on foot in fifteen minutes, and full enough to fill a long weekend.</p><h2>Day one: the harbour</h2><p>Start at the Upper Barrakka Gardens for the view over the Grand Harbour, then take the ferry across to the Three Cities.</p><h2>Day two: the old streets</h2><p>Walk Republic Street early, before the day trippers arrive, and stop for pastizzi wherever there is a queue.</p><h2>Day three: the coast</h2><p>Take the bus north for a swim, and be back for sunset on the bastions.</p>",
    coverImage: "https://images.unsplash.com/photo-1563993297290-609c9406efcd?auto=format&fit=crop&w=1600&q=80",
    coverAlt: "Valletta's harbour at sunset",
    categorySlug: "travel-guides",
    status: "published",
    publishedAt: "2026-11-20T09:00:00+00:00",
    authorName: "The Roomsville team"
  }
]

/* The blog as the seed has it, for when the server can't be reached (built from the lists above). */
const fallbackPosts = (): BlogPost[] => DEFAULT_BLOG_POSTS
  .filter((p) => p.status === 'published')
  .map(({ categorySlug, bodyHtml, ...p }, i) => {
    const c = DEFAULT_BLOG_CATEGORIES.find((x) => x.slug === categorySlug)
    return {
      ...p, bodyHtml, id: `default-${i}`, updatedAt: p.publishedAt ?? '',
      coverUrl: p.coverImage?.startsWith('https://') ? p.coverImage : null,
      category: c ? { id: `default-${c.slug}`, slug: c.slug, name: c.name } : null,
    }
  })

export function fallbackBlogIndex(q: { category?: string; page?: number; pageSize?: number }): BlogIndex {
  const page = q.page ?? 1
  const pageSize = q.pageSize ?? 9
  const all = fallbackPosts()
  const list = all.filter((p) => !q.category || p.category?.slug === q.category)
  return {
    items: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pageSize,
    categories: DEFAULT_BLOG_CATEGORIES.map((c) => ({ ...c, id: `default-${c.slug}`, posts: all.filter((p) => p.category?.slug === c.slug).length })),
  }
}

export function fallbackBlogPost(slug: string): BlogPostPage | null {
  const all = fallbackPosts()
  const post = all.find((p) => p.slug === slug)
  return post ? { ...post, bodyHtml: post.bodyHtml ?? '', more: all.filter((p) => p.slug !== slug).slice(0, 3) } : null
}
