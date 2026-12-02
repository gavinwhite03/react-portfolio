import React from 'react'

const About = () => {
  return (
    <section name='about' className='w-full bg-white text-ink'>
      <div className='max-w-[1000px] mx-auto px-6 py-24 sm:py-32 grid md:grid-cols-2 gap-10 md:gap-16 md:items-center'>
        <div>
          <p className='eyebrow text-accent'>About</p>
          <h2 className='mt-4 text-3xl sm:text-4xl font-bold leading-tight'>
            Hi, I'm Gavin. Please take a look around.
          </h2>
        </div>
        <div className='space-y-5 text-[17px] leading-8 text-ink-soft'>
          <p>
            I graduated in Computer Science from York St John University in the UK, where I specialised in
            data science and machine learning with Python.
          </p>
          <p>
            I like building software end to end, from data pipelines and models to the web apps that put them
            in people's hands. The projects below are personal ones I've built to sharpen those skills, and
            I'm looking for my first role as a data scientist or software engineer.
          </p>
          <p>
            As a semi-professional footballer and lifelong sports fan, I'm always looking for new ways to use
            data to understand performance and outcomes in sport.
          </p>
        </div>
      </div>
    </section>
  )
}

export default About
