import React from 'react'
import { Link } from 'react-router-dom'
import premScraping from '../assests/premScraping.png'
import whats4dinner from '../assests/whats4dinner.webp'
import rerate from '../assests/rerate.jpg'
import tripleFeature from '../assests/tripleFeature.avif'

// `router: true` links stay inside this React app (react-router <Link>).
// Triple Feature (and Rerate, a page inside it) is a separate Next.js app served
// at /triple-feature by the rewrite in vercel.json, so it needs a full page load (<a>).
const PROJECTS = [
  {
    eyebrow: 'Web app · Next.js',
    title: 'Triple Feature: three film picks in a 3D theatre',
    tags: ['Next.js', 'Three.js', 'Recommendations'],
    description:
      'Reads your Letterboxd history and picks three films for tonight, presented on the screens of a 3D movie theatre.',
    image: tripleFeature,
    links: [
      { label: 'Try it out', href: '/triple-feature' },
      { label: 'Code', href: 'https://github.com/gavinwhite03/react-portfolio/tree/main/triple-feature' },
    ],
  },
  {
    eyebrow: 'Web app · React',
    title: "What's 4 Dinner: recipes from what's in your pantry",
    tags: ['React', 'TypeScript'],
    description:
      'Add the ingredients you already have and get recipe ideas you can actually cook tonight.',
    image: whats4dinner,
    links: [
      { label: 'Try it out', href: '/whats-4-dinner', router: true },
      { label: 'Code', href: 'https://github.com/gavinwhite03/whats-4-dinner' },
    ],
  },
  {
    eyebrow: 'Data science · Python',
    title: 'Premier League scraping and match predictions',
    tags: ['Python', 'Machine learning', 'Web scraping'],
    description:
      'Scrapes match data from recent seasons and trains a machine-learning model to predict the outcome of Premier League fixtures.',
    image: premScraping,
    links: [{ label: 'Code', href: 'https://github.com/gavinwhite03/Football-Data-Scraping' }],
  },
  {
    eyebrow: 'Web app · Next.js',
    title: 'Rerate: rerate your whole Letterboxd history',
    tags: ['Next.js', 'TypeScript', 'UX'],
    description:
      'Rerate hundreds of films in minutes: pick a benchmark film for each rating, go through your films one arrow key at a time, then export a CSV that updates your Letterboxd ratings and leaves your diary untouched.',
    image: rerate,
    links: [
      { label: 'Try it out', href: '/triple-feature/rerate' },
      { label: 'Code', href: 'https://github.com/gavinwhite03/react-portfolio/tree/main/triple-feature#rerate' },
    ],
  },
]

const ProjectLink = ({ label, href, router }) => {
  const cls =
    'text-xs font-bold uppercase tracking-[0.2em] text-ink hover:text-accent transition-colors'
  const content = (
    <>
      {label} <span aria-hidden='true'>&#10142;</span>
    </>
  )
  if (router) return <Link to={href} className={cls}>{content}</Link>
  const external = href.startsWith('http')
  return (
    <a href={href} className={cls} {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}>
      {content}
    </a>
  )
}

const ProjectRow = ({ project, flip }) => (
  <article className='grid md:grid-cols-2 gap-10 md:gap-16 items-center'>
    <div className={flip ? 'md:order-2' : ''}>
      <p className='eyebrow text-ink-faint'>{project.eyebrow}</p>
      <h3 className='mt-3 text-2xl sm:text-3xl font-bold leading-snug text-ink'>{project.title}</h3>
      <div className='mt-4 flex flex-wrap gap-2'>
        {project.tags.map((t) => (
          <span
            key={t}
            className='px-2.5 py-1 rounded text-[10px] font-bold uppercase tracking-[0.15em] text-accent bg-accent/10'
          >
            {t}
          </span>
        ))}
      </div>
      <p className='mt-5 text-[16px] leading-7 text-ink-soft'>{project.description}</p>
      <div className='mt-6 flex flex-wrap gap-x-8 gap-y-3'>
        {project.links.map((l) => (
          <ProjectLink key={l.label} {...l} />
        ))}
      </div>
    </div>

    <div className={`relative ${flip ? 'md:order-1' : ''}`}>
      {/* offset colour block behind the image */}
      <div
        className={`absolute top-8 bottom-8 w-16 bg-accent ${flip ? '-left-4 sm:-left-6' : '-right-4 sm:-right-6'}`}
        aria-hidden='true'
      />
      <img
        src={project.image}
        alt=''
        className='relative w-full aspect-square object-cover shadow-xl shadow-black/15'
        loading='lazy'
      />
    </div>
  </article>
)

const Work = () => {
  return (
    <section name='work' className='w-full bg-paper text-ink overflow-hidden'>
      <div className='max-w-[1000px] mx-auto px-6 py-24 sm:py-32'>
        <p className='eyebrow text-accent'>Work</p>
        <h2 className='mt-4 text-3xl sm:text-4xl font-bold'>Selected projects</h2>

        <div className='mt-16 space-y-24 sm:space-y-32'>
          {PROJECTS.map((p, i) => (
            <ProjectRow key={p.title} project={p} flip={i % 2 === 1} />
          ))}
        </div>
      </div>
    </section>
  )
}

export default Work
