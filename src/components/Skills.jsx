import React from 'react'
import GitHub from '../assests/github.png'
import Python from '../assests/python.png'
import html from '../assests/html.png'
import js from '../assests/javascript.png'
import sql from '../assests/sql.png'
import ReactIcon from '../assests/react.png'
import css from '../assests/css.png'
import Csharp from '../assests/Csharp.png'

const SKILLS = [
  { name: 'Python', img: Python },
  { name: 'SQL', img: sql },
  { name: 'JavaScript', img: js },
  { name: 'React', img: ReactIcon },
  { name: 'HTML', img: html },
  { name: 'CSS', img: css },
  { name: 'C#', img: Csharp },
  { name: 'GitHub', img: GitHub },
]

const Skills = () => {
  return (
    <section name='skills' className='w-full bg-navy text-light'>
      <div className='max-w-[1000px] mx-auto px-6 py-24 sm:py-32'>
        <p className='eyebrow text-accent'>Skills</p>
        <h2 className='mt-4 text-3xl sm:text-4xl font-bold'>Languages &amp; tools I work with</h2>

        <div className='mt-12 grid grid-cols-2 sm:grid-cols-4 gap-4 sm:gap-6'>
          {SKILLS.map(({ name, img }) => (
            <div
              key={name}
              className='rounded-xl bg-navy-light/60 ring-1 ring-white/5 py-8 flex flex-col items-center gap-4 hover:-translate-y-1 hover:ring-accent/60 transition duration-300'
            >
              <img className='w-14 h-14 object-contain' src={img} alt='' />
              <p className='text-xs font-bold uppercase tracking-[0.2em] text-slate'>{name}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export default Skills
