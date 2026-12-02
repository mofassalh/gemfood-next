'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase'
import { RESTAURANT_ID } from '@/lib/restaurant'
import Navbar from '@/components/Navbar'
import HeroSection from '@/components/HeroSection'
import FeaturedItems from '@/components/FeaturedItems'
import ReviewsSection from '@/components/ReviewsSection'
import Footer from '@/components/Footer'

export default function Home() {
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null)
  const router = useRouter()

  useEffect(() => {
    const saved = localStorage.getItem('selectedLocationName')
    if (saved) setSelectedLocation(saved)

    // Load location count
    const supabase = createClient()
    supabase
      .from('locations')
      .select('id, name')
      .eq('is_active', true)
      .eq('restaurant_id', RESTAURANT_ID)
      .then(({ data }) => {
        // Gem Food has a single location: always use it, never ask the customer
        if (!data || data.length === 0) return
        if (localStorage.getItem('selectedLocationId') !== String(data[0].id)) {
          localStorage.setItem('selectedLocationId', data[0].id)
          localStorage.setItem('selectedLocationName', data[0].name)
          setSelectedLocation(data[0].name)
        }
      })
  }, [])

  const handleOrderClick = () => {
    router.push('/menu')
  }

  return (
    <main className="min-h-screen bg-white">
      <Navbar
        selectedLocation={selectedLocation}
        onLocationClick={() => {}}
      />
      <HeroSection onOrderClick={handleOrderClick} />
      <FeaturedItems onOrderClick={handleOrderClick} />
      <ReviewsSection />
      <Footer />
    </main>
  )
}
