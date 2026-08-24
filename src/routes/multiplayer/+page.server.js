import { course as practiceCourse } from "$lib/courses/practice";

export function load() {
  return { courses: [practiceCourse] };
}
