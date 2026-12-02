import React, { useEffect, useState } from 'react'
import { FaBars, FaTimes } from 'react-icons/fa'
import Logo from '../assests/logo.png'
import { Link } from 'react-scroll'

const LINKS = ['home', 'about', 'skills', 'work', 'contact']

const Navbar = () => {
  const [nav, setNav] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const handleClick = () => setNav(!nav)

  // Transparent over the hero, solid navy once you scroll into the page.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > window.innerHeight * 0.6)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <div
      className={`fixed z-20 w-full h-[72px] flex justify-between items-center px-2 sm:px-6 text-white transition-colors duration-300 ${
        scrolled ? 'bg-navy/95 backdrop-blur shadow-lg shadow-black/20' : 'bg-transparent'
      }`}
    >
      <Link to='home' smooth={true} duration={500} className='cursor-pointer'>
        <img src={Logo} alt='Gavin White' className='w-[110px] h-auto' />
      </Link>

      <ul className='hidden md:flex'>
        {LINKS.map((id) => (
          <li key={id}>
            <Link
              to={id}
              smooth={true}
              duration={500}
              className='text-xs font-bold uppercase tracking-[0.25em] text-white/80 hover:text-white transition-colors'
            >
              {id}
            </Link>
          </li>
        ))}
      </ul>

      {/* Hamburger */}
      <button onClick={handleClick} aria-label='Menu' className='md:hidden z-30 mr-4 text-xl'>
        {!nav ? <FaBars /> : <FaTimes />}
      </button>

      {/* Mobile Menu */}
      <ul
        className={
          !nav
            ? 'hidden'
            : 'absolute z-20 top-0 left-0 w-full h-screen bg-navy flex flex-col justify-center items-center'
        }
      >
        {LINKS.map((id) => (
          <li key={id} className='py-6 text-3xl font-bold uppercase tracking-[0.2em]'>
            <Link onClick={handleClick} to={id} smooth={true} duration={500}>
              {id}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default Navbar
