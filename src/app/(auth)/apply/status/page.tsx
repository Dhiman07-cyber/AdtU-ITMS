import { redirect } from 'next/navigation';

export default function ApplicationStatusRedirect() {
  redirect('/apply/form');
}
