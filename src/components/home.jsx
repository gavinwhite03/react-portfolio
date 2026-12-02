import React from 'react'
import { HiChevronDown } from 'react-icons/hi'
import { Link } from 'react-scroll'
import FluidBackground from './FluidBackground.jsx'

const Home = () => {
  return (
    <div name='home' className='relative w-full h-screen min-h-[560px] overflow-hidden bg-navy'>
      <div className='absolute inset-0'>
        <FluidBackground />
      </div>

      <div className='relative z-[1] h-full max-w-[1000px] mx-auto px-6 flex flex-col justify-center items-center text-center text-white'>
        <p className='text-xs sm:text-sm font-bold uppercase tracking-[0.35em] text-white/90'>
          Data Scientist &amp; Software Engineer
        </p>
        <h1 className='mt-6 text-5xl sm:text-7xl font-bold tracking-tight drop-shadow-[0_2px_24px_rgba(0,0,0,0.35)]'>
          Gavin White
        </h1>
        <p className='mt-6 text-base sm:text-lg font-semibold leading-relaxed text-white/90'>
          Computer Science graduate, York St John University
          <br />
          Machine learning &middot; web apps &middot; sports analytics
        </p>
      </div>

      <Link
        to='about'
        smooth={true}
        duration={600}
        aria-label='Scroll to about'
        className='absolute z-[1] bottom-6 left-1/2 -translate-x-1/2 text-white/80 hover:text-white cursor-pointer animate-nudge'
      >
        <HiChevronDown size={40} />
      </Link>
    </div>
  )
}

export default Home
